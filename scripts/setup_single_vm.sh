#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

echo "==> 1. Enabling BBR Kernel Congestion Control & IP Forwarding..."
cat <<'EOF' > /etc/sysctl.d/99-v2ray-bbr.conf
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
EOF
sysctl --system

echo "==> 2. Installing iptables & utilities..."
echo iptables-persistent iptables-persistent/autosave_v4 boolean true | debconf-set-selections
echo iptables-persistent iptables-persistent/autosave_v6 boolean true | debconf-set-selections
apt-get update -y
apt-get install -y iptables-persistent openssl socat ca-certificates python3 python3-pip curl jq

DEFAULT_IFACE=$(ip route show default | awk '{print $5}')
echo "==> Default interface: $DEFAULT_IFACE"
iptables -t nat -C POSTROUTING -o "$DEFAULT_IFACE" -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -o "$DEFAULT_IFACE" -j MASQUERADE
iptables-save > /etc/iptables/rules.v4 || true

echo "==> 3. Installing Official Xray-Core..."
bash -c "$(curl -L https://github.com/XTLS/Xray-install/raw/main/install-release.sh)" @ install

mkdir -p /etc/xray /var/log/xray /usr/local/etc/xray

echo "==> 4. Generating TLS Certificate for Package Bypass (v.whatsapp.net)..."
if [ ! -f /etc/xray/server.key ]; then
    openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
        -keyout /etc/xray/server.key \
        -out /etc/xray/server.crt \
        -subj "/C=LK/ST=Western/L=Colombo/O=TelecomVPN/OU=EdgeBypass/CN=v.whatsapp.net" \
        -addext "subjectAltName = DNS:v.whatsapp.net,DNS:images.zoom.us,DNS:teams.microsoft.com"
fi

echo "==> 5. Writing Production Xray-Core Config on Port 443..."
cat <<'EOF' > /etc/xray/config.json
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
        "decryption": "none"
      },
      "streamSettings": {
        "network": "ws",
        "security": "tls",
        "tlsSettings": {
          "certificates": [
            {
              "certificateFile": "/etc/xray/server.crt",
              "keyFile": "/etc/xray/server.key"
            }
          ]
        },
        "wsSettings": {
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
EOF

# Fix permissions
cp /etc/xray/config.json /usr/local/etc/xray/config.json
chmod 644 /etc/xray/server.key /etc/xray/server.crt
chown -R nobody:nogroup /etc/xray /var/log/xray /usr/local/etc/xray

systemctl enable xray
systemctl restart xray

echo "==> 6. Setting up Telemetry & Sync Daemon on 0.0.0.0:8443..."
mkdir -p /opt/vpn-edge-daemon

cat <<'EOF' > /opt/vpn-edge-daemon/daemon.py
#!/usr/bin/env python3
import subprocess
import time
import os
import json
import logging
import threading
from http.server import HTTPServer, BaseHTTPRequestHandler
import urllib.request

NODE_ID = os.getenv("NODE_ID", "gcp-us-central1-node-01")
CONTROL_PLANE_URL = os.getenv("CONTROL_PLANE_URL", "http://127.0.0.1:4000/api/nodes/telemetry")
NODE_API_SECRET = os.getenv("NODE_API_SECRET", "super-secure-node-secret")
HTTP_PORT = int(os.getenv("DAEMON_PORT", "8443"))
POLL_INTERVAL = int(os.getenv("POLL_INTERVAL_SECONDS", "5"))

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("V2RayEdgeDaemon")

prev_counters = {}
lock = threading.Lock()

def add_xray_client(uuid_str, email_str):
    cmd = [
        "xray", "api", "adi",
        "--server=127.0.0.1:10085",
        "--tag=vless-inbound-443",
        f'--account={{"id": "{uuid_str}", "flow": "", "encryption": "none", "level": 0, "email": "{email_str}"}}'
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode == 0:
        logger.info(f"Successfully added Xray VLESS user: {email_str} ({uuid_str})")
        return True, "User registered"
    else:
        logger.error(f"Failed to add user to Xray: {res.stderr}")
        return False, res.stderr

def remove_xray_client(email_str):
    cmd = [
        "xray", "api", "rmi",
        "--server=127.0.0.1:10085",
        "--tag=vless-inbound-443",
        f"--email={email_str}"
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    return res.returncode == 0

def get_xray_stats():
    cmd = ["xray", "api", "statsquery", "--server=127.0.0.1:10085", "--reset=false"]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        return {}
    try:
        data = json.loads(res.stdout)
        stats = {}
        for item in data.get("stat", []):
            stats[item["name"]] = int(item.get("value", 0))
        return stats
    except Exception as e:
        logger.warning(f"Error parsing stats: {e}")
        return {}

class DaemonHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        auth_header = self.headers.get("Authorization", "")
        if auth_header != f"Bearer {NODE_API_SECRET}":
            self.send_response(401)
            self.end_headers()
            self.wfile.write(b'{"error": "Unauthorized"}')
            return

        content_len = int(self.headers.get("Content-Length", 0))
        post_body = self.rfile.read(content_len)
        
        try:
            req_data = json.loads(post_body.decode("utf-8"))
        except Exception:
            self.send_response(400)
            self.end_headers()
            return

        if self.path == "/peers/add":
            uuid_str = req_data.get("uuid")
            email_str = req_data.get("email", "client@telecom.lk")
            ok, msg = add_xray_client(uuid_str, email_str)
            self.send_response(200 if ok else 500)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"success": ok, "message": msg}).encode("utf-8"))
            return

        elif self.path == "/peers/remove":
            email_str = req_data.get("email")
            ok = remove_xray_client(email_str)
            self.send_response(200 if ok else 500)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"success": ok}).encode("utf-8"))
            return

        self.send_response(404)
        self.end_headers()

    def do_GET(self):
        if self.path == "/health":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"status": "HEALTHY", "protocol": "V2RAY_VLESS"}')
            return
        elif self.path == "/stats":
            stats = get_xray_stats()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"node": NODE_ID, "stats": stats}).encode("utf-8"))
            return

        self.send_response(404)
        self.end_headers()

def run_server():
    server = HTTPServer(("0.0.0.0", HTTP_PORT), DaemonHandler)
    logger.info(f"Telemetry & Control Daemon listening on port {HTTP_PORT}")
    server.serve_forever()

if __name__ == "__main__":
    run_server()
EOF

chmod +x /opt/vpn-edge-daemon/daemon.py

cat <<'EOF' > /etc/systemd/system/vpn-edge-daemon.service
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
EOF

systemctl daemon-reload
systemctl enable vpn-edge-daemon
systemctl restart vpn-edge-daemon

echo "==> All-in-One Xray & Telemetry setup complete on this VM!"
