#!/usr/bin/env python3
"""
==============================================================================
Edge Node WireGuard Telemetry Agent & Peer Sync Daemon
Runs directly on AWS, GCP, and Azure WireGuard Gateways
Features:
1. REST API to dynamically add/remove WireGuard peers in kernel space
2. Telemetry collector polling `wg show <iface> transfer` and pushing byte deltas
==============================================================================
"""

import os
import sys
import time
import json
import logging
import threading
import subprocess
from http.server import HTTPServer, BaseHTTPRequestHandler
import urllib.request

# Configuration via Environment Variables
INTERFACE = os.getenv("WG_INTERFACE", "wg0")
NODE_ID = os.getenv("NODE_ID", "edge-node-01")
CONTROL_PLANE_URL = os.getenv("CONTROL_PLANE_URL", "http://vpn-control-plane:4000/api/nodes/telemetry")
NODE_API_SECRET = os.getenv("NODE_API_SECRET", "super-secure-node-secret")
HTTP_PORT = int(os.getenv("DAEMON_PORT", "8443"))
POLL_INTERVAL = int(os.getenv("POLL_INTERVAL_SECONDS", "5"))

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] [%(name)s] %(message)s"
)
logger = logging.getLogger("WG-Daemon")

# In-memory tracking of previous transfer counters { public_key: { "rx": int, "tx": int } }
prev_counters = {}
lock = threading.Lock()

# -----------------------------------------------------------------------------
# WireGuard Kernel Execution Helpers
# -----------------------------------------------------------------------------
def run_cmd(cmd_list):
    logger.info("Executing: %s", " ".join(cmd_list))
    res = subprocess.run(cmd_list, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if res.returncode != 0:
        logger.error("Command failed: %s", res.stderr)
        raise RuntimeError(res.stderr)
    return res.stdout

def get_wg_transfer_stats():
    try:
        raw = run_cmd(["wg", "show", INTERFACE, "transfer"])
        stats = {}
        for line in raw.strip().split("\n"):
            if not line:
                continue
            parts = line.split("\t")
            if len(parts) >= 3:
                pubkey = parts[0].strip()
                rx = int(parts[1].strip())
                tx = int(parts[2].strip())
                stats[pubkey] = {"rx": rx, "tx": tx}
        return stats
    except Exception as e:
        logger.error("Failed to read WireGuard transfer statistics: %s", e)
        return {}

def add_wireguard_peer(public_key, allowed_ip, preshared_key=None):
    cmd = ["wg", "set", INTERFACE, "peer", public_key, "allowed-ips", allowed_ip]
    if preshared_key:
        psk_file = f"/tmp/psk_{int(time.time()*1000)}.tmp"
        with open(psk_file, "w") as f:
            f.write(preshared_key)
        cmd.extend(["preshared-key", psk_file])
        run_cmd(cmd)
        if os.path.exists(psk_file):
            os.remove(psk_file)
    else:
        run_cmd(cmd)
    logger.info("Successfully registered peer %s with IP %s in kernel wg table", public_key, allowed_ip)

def remove_wireguard_peer(public_key):
    cmd = ["wg", "set", INTERFACE, "peer", public_key, "remove"]
    run_cmd(cmd)
    logger.info("Removed peer %s from kernel wg table", public_key)

# -----------------------------------------------------------------------------
# HTTP Handler for Dynamic Peer Management
# -----------------------------------------------------------------------------
class PeerManagementHandler(BaseHTTPRequestHandler):
    def _authenticate(self):
        auth = self.headers.get("X-Node-Secret")
        if not auth or auth != NODE_API_SECRET:
            self.send_response(401)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"error": "Unauthorized"}')
            return False
        return True

    def do_POST(self):
        if not self._authenticate():
            return
        
        if self.path == "/api/peers":
            content_length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(content_length).decode("utf-8")
            try:
                data = json.loads(body)
                pubkey = data["public_key"]
                allowed_ip = data["allowed_ip"]
                psk = data.get("preshared_key")

                add_wireguard_peer(pubkey, allowed_ip, psk)

                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"status": "PEER_ADDED"}')
            except Exception as e:
                self.send_response(500)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))
        else:
            self.send_response(404)
            self.end_headers()

    def do_DELETE(self):
        if not self._authenticate():
            return

        if self.path.startswith("/api/peers/"):
            pubkey = urllib.request.unquote(self.path[len("/api/peers/"):])
            try:
                remove_wireguard_peer(pubkey)
                with lock:
                    if pubkey in prev_counters:
                        del prev_counters[pubkey]

                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"status": "PEER_REMOVED"}')
            except Exception as e:
                self.send_response(500)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))
        else:
            self.send_response(404)
            self.end_headers()

    def do_GET(self):
        if self.path == "/health":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"status": "HEALTHY"}')
        else:
            self.send_response(404)
            self.end_headers()

# -----------------------------------------------------------------------------
# Background Telemetry Streamer
# -----------------------------------------------------------------------------
def telemetry_loop():
    global prev_counters
    logger.info("Telemetry background streamer started (interval=%ss)...", POLL_INTERVAL)

    while True:
        try:
            current_stats = get_wg_transfer_stats()
            deltas = []

            with lock:
                for pubkey, stats in current_stats.items():
                    if pubkey in prev_counters:
                        d_rx = max(0, stats["rx"] - prev_counters[pubkey]["rx"])
                        d_tx = max(0, stats["tx"] - prev_counters[pubkey]["tx"])
                        if d_rx > 0 or d_tx > 0:
                            deltas.append({
                                "public_key": pubkey,
                                "delta_rx": d_rx,
                                "delta_tx": d_tx,
                                "total_rx": stats["rx"],
                                "total_tx": stats["tx"]
                            })
                    else:
                        deltas.append({
                            "public_key": pubkey,
                            "delta_rx": stats["rx"],
                            "delta_tx": stats["tx"],
                            "total_rx": stats["rx"],
                            "total_tx": stats["tx"]
                        })
                prev_counters = current_stats

            if deltas:
                payload = {
                    "node_id": NODE_ID,
                    "timestamp": int(time.time()),
                    "peers": deltas
                }
                data = json.dumps(payload).encode("utf-8")
                req = urllib.request.Request(
                    CONTROL_PLANE_URL,
                    data=data,
                    headers={
                        "Content-Type": "application/json",
                        "X-Node-Secret": NODE_API_SECRET
                    }
                )
                try:
                    with urllib.request.urlopen(req, timeout=4) as resp:
                        pass
                except Exception as ex:
                    logger.warning("Telemetry push to %s failed: %s", CONTROL_PLANE_URL, ex)

        except Exception as e:
            logger.error("Error in telemetry loop: %s", e)

        time.sleep(POLL_INTERVAL)

def run_server():
    server = HTTPServer(("0.0.0.0", HTTP_PORT), PeerManagementHandler)
    logger.info("Edge Peer Management HTTP API listening on port %s", HTTP_PORT)
    server.serve_forever()

if __name__ == "__main__":
    t = threading.Thread(target=telemetry_loop, daemon=True)
    t.start()
    run_server()
