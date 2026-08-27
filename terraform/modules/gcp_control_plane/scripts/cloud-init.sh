#!/usr/bin/env bash
# ==============================================================================
# Cloud-Init Bootstrap for 100% Single All-in-One GCP VM (Control Plane + V2Ray)
# Web Portal (80/4000) • Xray VLESS (443) • Telemetry (8443) • WireGuard (51820)
# ==============================================================================
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive

echo "==> 1. Enabling Google BBR TCP Acceleration & Forwarding..."
cat <<'EOF_SYS' > /etc/sysctl.d/99-v2ray-bbr.conf
net.ipv4.ip_forward = 1
net.ipv6.conf.all.forwarding = 1
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
net.core.rmem_max = 134217728
net.core.wmem_max = 134217728
net.ipv4.tcp_rmem = 4096 87380 67108864
net.ipv4.tcp_wmem = 4096 65536 67108864
net.core.netdev_max_backlog = 250000
net.core.somaxconn = 65535
net.ipv4.tcp_fastopen = 3
EOF_SYS
sysctl --system

echo "==> 2. Installing System Packages & Docker..."
echo iptables-persistent iptables-persistent/autosave_v4 boolean true | debconf-set-selections
echo iptables-persistent iptables-persistent/autosave_v6 boolean true | debconf-set-selections
apt-get update -y
apt-get install -y docker.io docker-compose-v2 git curl jq ca-certificates iptables-persistent openssl socat python3 python3-pip

DEFAULT_IFACE=$(ip route show default | awk '{print $5}')
iptables -t nat -C POSTROUTING -o "$DEFAULT_IFACE" -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -o "$DEFAULT_IFACE" -j MASQUERADE
iptables-save > /etc/iptables/rules.v4 || true

systemctl enable docker
systemctl start docker

echo "==> 3. Installing Official Xray-Core..."
bash -c "$(curl -L https://github.com/XTLS/Xray-install/raw/main/install-release.sh)" @ install

mkdir -p /etc/xray /var/log/xray /usr/local/etc/xray
if [ ! -f /etc/xray/server.key ]; then
    openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
        -keyout /etc/xray/server.key \
        -out /etc/xray/server.crt \
        -subj "/C=LK/ST=Western/L=Colombo/O=TelecomVPN/OU=EdgeBypass/CN=v.whatsapp.net" \
        -addext "subjectAltName = DNS:v.whatsapp.net,DNS:images.zoom.us,DNS:teams.microsoft.com"
fi

cat <<'EOF_XRAY' > /etc/xray/config.json
{
  "log": {
    "loglevel": "warning",
    "access": "/var/log/xray/access.log",
    "error": "/var/log/xray/error.log"
  },
  "stats": {},
  "api": {
    "tag": "api",
    "services": ["StatsService", "HandlerService"]
  },
  "policy": {
    "levels": {
      "0": {
        "statsUserUplink": true,
        "statsUserDownlink": true
      }
    },
    "system": {
      "statsInboundUplink": true,
      "statsInboundDownlink": true
    }
  },
  "inbounds": [
    {
      "tag": "vless-inbound-443",
      "port": 443,
      "protocol": "vless",
      "settings": {
        "clients": [
          {
            "id": "e0e854b4-4b53-488b-a78b-9fa7d1000001",
            "email": "master-default@vpn.internal",
            "level": 0
          }
        ],
        "decryption": "none",
        "fallbacks": [
          {
            "path": "/vpn-ws",
            "dest": 10086,
            "xver": 1
          },
          {
            "dest": 80,
            "xver": 0
          }
        ]
      },
      "streamSettings": {
        "network": "tcp",
        "security": "tls",
        "tlsSettings": {
          "alpn": ["http/1.1"],
          "certificates": [
            {
              "certificateFile": "/etc/xray/server.crt",
              "keyFile": "/etc/xray/server.key"
            }
          ]
        }
      }
    },
    {
      "tag": "vless-ws-inbound",
      "listen": "127.0.0.1",
      "port": 10086,
      "protocol": "vless",
      "settings": {
        "clients": [
          {
            "id": "e0e854b4-4b53-488b-a78b-9fa7d1000001",
            "email": "master-default@vpn.internal",
            "level": 0
          }
        ],
        "decryption": "none"
      },
      "streamSettings": {
        "network": "ws",
        "security": "none",
        "wsSettings": {
          "acceptProxyProtocol": true,
          "path": "/vpn-ws"
        }
      }
    },
    {
      "tag": "api-inbound",
      "listen": "127.0.0.1",
      "port": 10085,
      "protocol": "dokodemo-door",
      "settings": {
        "address": "127.0.0.1"
      }
    }
  ],
  "outbounds": [
    {
      "protocol": "freedom",
      "tag": "direct"
    },
    {
      "protocol": "blackhole",
      "tag": "block"
    }
  ],
  "routing": {
    "domainStrategy": "AsIs",
    "rules": [
      {
        "type": "field",
        "inboundTag": ["api-inbound"],
        "outboundTag": "api"
      }
    ]
  }
}
EOF_XRAY

cp /etc/xray/config.json /usr/local/etc/xray/config.json
chmod 644 /etc/xray/server.key /etc/xray/server.crt
chown -R nobody:nogroup /etc/xray /var/log/xray /usr/local/etc/xray

systemctl enable xray
systemctl restart xray

echo "==> 4. Setting up Telemetry & Sync Daemon on 0.0.0.0:8443..."
mkdir -p /opt/vpn-edge-daemon

cat <<'EOF_DAEMON' > /opt/vpn-edge-daemon/daemon.py
#!/usr/bin/env python3
import subprocess, time, os, json, logging, threading
from http.server import HTTPServer, BaseHTTPRequestHandler
import urllib.request

NODE_ID = os.getenv("NODE_ID", "gcp-us-central1-node-01")
NODE_API_SECRET = os.getenv("NODE_API_SECRET", "super-secure-node-secret")
HTTP_PORT = int(os.getenv("DAEMON_PORT", "8443"))

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("V2RayEdgeDaemon")

def update_limit(uuid_str, max_devices):
    limits_file = "/opt/vpn-edge-daemon/limits.json"
    limits = {}
    if os.path.exists(limits_file):
        try:
            with open(limits_file, "r") as f: limits = json.load(f)
        except: pass
    limits[uuid_str] = max_devices
    with open(limits_file, "w") as f: json.dump(limits, f)

def remove_limit(uuid_str):
    limits_file = "/opt/vpn-edge-daemon/limits.json"
    if os.path.exists(limits_file):
        try:
            with open(limits_file, "r") as f: limits = json.load(f)
            if uuid_str in limits:
                del limits[uuid_str]
                with open(limits_file, "w") as f: json.dump(limits, f)
        except: pass

def add_xray_client(uuid_str, email_str):
    try:
        for cfg_path in ["/etc/xray/config.json", "/usr/local/etc/xray/config.json"]:
            if os.path.exists(cfg_path):
                with open(cfg_path, "r") as f:
                    config = json.load(f)
                for ib in config.get("inbounds", []):
                    if ib.get("protocol") == "vless" and "settings" in ib and "clients" in ib["settings"]:
                        clients = ib["settings"]["clients"]
                        if not any(c.get("id") == uuid_str for c in clients):
                            clients.append({"id": uuid_str, "email": email_str, "level": 0, "flow": ""})
                with open(cfg_path, "w") as f:
                    json.dump(config, f, indent=2)
        subprocess.run(["systemctl", "restart", "xray"], check=True)
        return True, ""
    except Exception as e:
        return False, str(e)

def remove_xray_client(uuid_str):
    try:
        for cfg_path in ["/etc/xray/config.json", "/usr/local/etc/xray/config.json"]:
            if os.path.exists(cfg_path):
                with open(cfg_path, "r") as f:
                    config = json.load(f)
                for ib in config.get("inbounds", []):
                    if ib.get("protocol") == "vless" and "settings" in ib and "clients" in ib["settings"]:
                        clients = ib["settings"]["clients"]
                        ib["settings"]["clients"] = [c for c in clients if c.get("id") != uuid_str and c.get("email") != uuid_str]
                with open(cfg_path, "w") as f:
                    json.dump(config, f, indent=2)
        subprocess.run(["systemctl", "restart", "xray"], check=True)
        return True
    except Exception as e:
        return False

def get_xray_stats():
    cmd = ["xray", "api", "statsquery", "--server=127.0.0.1:10085", "--reset=false"]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0: return {}
    try:
        data = json.loads(res.stdout)
        return {item["name"]: int(item.get("value", 0)) for item in data.get("stat", [])}
    except Exception: return {}

class DaemonHandler(BaseHTTPRequestHandler):
    def check_auth(self):
        if self.headers.get("Authorization", "") == f"Bearer {NODE_API_SECRET}": return True
        if self.headers.get("X-Node-Secret", "") == NODE_API_SECRET: return True
        self.send_response(401); self.end_headers(); return False

    def do_POST(self):
        if not self.check_auth(): return
        post_body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        try: req_data = json.loads(post_body.decode("utf-8"))
        except Exception: self.send_response(400); self.end_headers(); return
        if self.path in ["/peers/add", "/api/peers"]:
            uuid_val = req_data.get("uuid") or req_data.get("v2ray_uuid")
            max_dev = req_data.get("max_devices", 3)
            update_limit(uuid_val, max_dev)
            ok, msg = add_xray_client(uuid_val, req_data.get("email", "client@telecom.lk"))
            self.send_response(200 if ok else 500); self.send_header("Content-Type", "application/json"); self.end_headers()
            self.wfile.write(json.dumps({"success": ok, "message": msg}).encode("utf-8"))
        elif self.path == "/peers/remove":
            uuid_val = req_data.get("email")
            remove_limit(uuid_val)
            ok = remove_xray_client(uuid_val)
            self.send_response(200 if ok else 500); self.send_header("Content-Type", "application/json"); self.end_headers()
            self.wfile.write(json.dumps({"success": ok}).encode("utf-8"))
        else: self.send_response(404); self.end_headers()

    def do_DELETE(self):
        if not self.check_auth(): return
        if self.path.startswith("/api/peers/"):
            uuid_val = self.path.split("/")[-1]
            remove_limit(uuid_val)
            ok = remove_xray_client(uuid_val) # Best effort, might fail if email was used
            self.send_response(200 if ok else 500); self.send_header("Content-Type", "application/json"); self.end_headers()
            self.wfile.write(json.dumps({"success": ok}).encode("utf-8"))
        else: self.send_response(404); self.end_headers()

    def do_GET(self):
        if self.path == "/health":
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
            self.wfile.write(b'{"status": "HEALTHY", "protocol": "V2RAY_VLESS"}')
        elif self.path == "/stats":
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
            self.wfile.write(json.dumps({"node": NODE_ID, "stats": get_xray_stats()}).encode("utf-8"))
        else: self.send_response(404); self.end_headers()

if __name__ == "__main__":
    server = HTTPServer(("0.0.0.0", HTTP_PORT), DaemonHandler)
    server.serve_forever()
EOF_DAEMON

chmod +x /opt/vpn-edge-daemon/daemon.py

cat <<'EOF_SERVICE' > /etc/systemd/system/vpn-edge-daemon.service
[Unit]
Description=Telecom VPN Telemetry & Control Plane Daemon
After=network.target xray.service

[Service]
Type=simple
User=root
WorkingDirectory=/opt/vpn-edge-daemon
ExecStart=/usr/bin/python3 /opt/vpn-edge-daemon/daemon.py
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF_SERVICE

systemctl daemon-reload
systemctl enable vpn-edge-daemon
systemctl restart vpn-edge-daemon

cat <<'EOF_LIMITER' > /opt/vpn-edge-daemon/limiter.py
#!/usr/bin/env python3
import re, time, json, subprocess, threading, os

LIMITS_FILE = "/opt/vpn-edge-daemon/limits.json"
LOG_FILE = "/var/log/xray/access.log"
BLOCK_DURATION = 600
WINDOW = 180

active_ips = {}
blocked_ips = {}
lock = threading.Lock()

def load_limits():
    try:
        with open(LIMITS_FILE, "r") as f: return json.load(f)
    except: return {}

def block_ip(ip):
    if ip in blocked_ips: return
    print(f"Blocking IP {ip} for {BLOCK_DURATION}s")
    subprocess.run(["iptables", "-I", "INPUT", "-s", ip, "-j", "DROP"])
    blocked_ips[ip] = time.time() + BLOCK_DURATION

def cleanup_loop():
    while True:
        time.sleep(10)
        now = time.time()
        with lock:
            for uuid, ips in list(active_ips.items()):
                for ip in list(ips.keys()):
                    if now - ips[ip] > WINDOW: del ips[ip]
                if not ips: del active_ips[uuid]
            
            for ip, unblock_time in list(blocked_ips.items()):
                if now > unblock_time:
                    print(f"Unblocking IP {ip}")
                    subprocess.run(["iptables", "-D", "INPUT", "-s", ip, "-j", "DROP"])
                    del blocked_ips[ip]

threading.Thread(target=cleanup_loop, daemon=True).start()

print(f"Starting Xray Connection Limiter on {LOG_FILE}...")
if not os.path.exists(LOG_FILE): open(LOG_FILE, 'w').close()

log_pattern = re.compile(r"^\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2} ([\da-fA-F\.\:]+):\d+ accepted.*email: (\S+)")
proc = subprocess.Popen(["tail", "-F", LOG_FILE], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)

for line in iter(proc.stdout.readline, b''):
    match = log_pattern.match(line.decode("utf-8", errors="ignore"))
    if match:
        ip = match.group(1).split(':')[0] if ':' in match.group(1) and not '::' in match.group(1) else match.group(1)
        uuid = match.group(2)
        now = time.time()
        
        with lock:
            if ip in blocked_ips: continue
            
            if uuid not in active_ips: active_ips[uuid] = {}
            active_ips[uuid][ip] = now
            
            limits = load_limits()
            max_dev = limits.get(uuid, 3) # default 3 if not set
            
            if len(active_ips[uuid]) > max_dev:
                sorted_ips = sorted(active_ips[uuid].items(), key=lambda x: x[1])
                newest_ip = sorted_ips[-1][0]
                block_ip(newest_ip)
                del active_ips[uuid][newest_ip]
EOF_LIMITER

chmod +x /opt/vpn-edge-daemon/limiter.py

cat <<'EOF_LIMIT_SERVICE' > /etc/systemd/system/vpn-edge-limiter.service
[Unit]
Description=Telecom VPN Connection Limiter (Max Devices per Profile)
After=network.target xray.service

[Service]
Type=simple
User=root
WorkingDirectory=/opt/vpn-edge-daemon
ExecStart=/usr/bin/python3 /opt/vpn-edge-daemon/limiter.py
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF_LIMIT_SERVICE

systemctl daemon-reload
systemctl enable vpn-edge-limiter
systemctl restart vpn-edge-limiter

touch /var/log/cloud-init-done

