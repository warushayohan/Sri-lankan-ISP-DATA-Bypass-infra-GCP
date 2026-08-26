# Enterprise Multi-Cloud WireGuard & V2Ray/SNI Social Package VPN Platform

A high-performance, commercial-grade dual-protocol VPN service architecture spanning **Amazon Web Services (AWS)**, **Google Cloud Platform (GCP)**, and **Microsoft Azure**, featuring:
- **WireGuard (UDP 51820)** for line-rate throughput and low-latency gaming.
- **Xray/V2Ray over WebSocket + TLS (TCP 443)** for **ISP Social Package SNI Tunneling (Dialog & Mobitel WhatsApp, Facebook, Zoom, YouTube bypass)** without deducting normal data.
- **Secrets Management** with **HashiCorp Vault**.
- **Real-Time Bandwidth Quota Enforcement** with **Redis atomic counters**.
- **User & Device Management** with **PostgreSQL**.
- **Automated CI/CD** with **GitHub Actions**.

---

## 1. High-Level Dual-Engine Architecture & Traffic Flow

```
                      ┌────────────────────────────────────────────────────────┐
                      │                     Clients / Apps                     │
                      │ • WireGuard Client (PC/Android/iOS)                    │
                      │ • Netmod Syna (.nm) / v2rayNG / HTTP Injector (.ehi)   │
                      └───────────────────────────┬────────────────────────────┘
                                                  │
                  ┌───────────────────────────────┴───────────────────────────────┐
                  │ (Raw UDP:51820)                                               │ (TCP:443 Spoofed SNI)
                  │ WireGuard Gaming Tunnel                                       │ WhatsApp / FB / Zoom Bypass
                  ▼                                                               ▼
        ┌─────────────────────────────────────────────────────────────────────────────────┐
        │                  Multi-Cloud Edge Gateways (AWS / GCP / Azure)                  │
        │  • Kernel WireGuard (UDP:51820) + BBR TCP Congestion Control                    │
        │  • Xray-Core VLESS/VMess WebSocket Server (TCP:443 + TLS)                       │
        │  • Edge Telemetry Daemon (Streams Byte Deltas every 5s)                         │
        └────────────────────────────────────────┬────────────────────────────────────────┘
                                                 │
                                                 │ 10Gbps Multi-Cloud Egress NAT
                                                 ▼
        ┌─────────────────────────────────────────────────────────────────────────────────┐
        │                                 Public Internet                                 │
        └─────────────────────────────────────────────────────────────────────────────────┘
                                                 ▲
                                                 │
            ┌────────────────────────────────────┴────────────────────────────────────┐
            │                  Real-Time Delta Stream (5s Telemetry)                  │
            ▼                                                                         ▼
  ┌──────────────────┐                                                     ┌──────────────────┐
  │  Redis Cluster   │ ◄────────── Quota Threshold & Cap Enforcer ─────────┤ Node.js Backend  │
  │  (Atomic In-Mem) │                                                     │ (Express/TS API) │
  └─────────┬────────┘                                                     └────────┬─────────┘
            │                                                                       │
            └──────────── Sync Rollup Every 2 min ──► PostgreSQL ◄──────────────────┘
```

---

## 2. Supported Protocols & Client Formats

| Protocol / Format | Target Apps | Port | Use Case |
| :--- | :--- | :--- | :--- |
| **WireGuard (`.conf` / QR)** | Official WireGuard App (PC/Android/iOS) | UDP `51820` | Ultra-fast gaming (lowest ping), raw throughput, streaming. |
| **VLESS over WS+TLS (`vless://`)** | v2rayNG, NekoBox, Streisand, Shadowrocket | TCP `443` | **Dialog/Mobitel Social Package Bypass** (`v.whatsapp.net`, `zoom.us`). |
| **VMess (`vmess://`)** | Legacy V2Ray Clients | TCP `443` | Base64 JSON universal import. |
| **Netmod Syna (`.nm`)** | Netmod PC (Windows) / Netmod Android | TCP `443` | 1-Click Import file with embedded SNI headers. |
| **HTTP Injector (`.ehi` Payload)** | HTTP Injector (Android) | TCP `443` | Custom SSL payload injection with SNI host. |

---

## 3. Directory Structure

```
telecome/
├── terraform/
│   ├── modules/
│   └── environments/
│       └── production/            # Production root orchestrating AWS, GCP, & Azure
├── vault/
│   ├── config/vault-policy.hcl    # Fine-grained access control policies
│   └── init-vault.sh              # KV-v2, Transit, and Dynamic PostgreSQL bootstrap
├── database/
│   ├── migrations/
│   │   └── 001_initial_schema.sql # PostgreSQL schema (Users, Plans, Bug Hosts, Peers)
│   └── seeds/
│       └── 001_seed_tiers.sql     # Seed plans & Dialog/Mobitel Bug Hosts
├── backend/
│   ├── src/
│   │   ├── config/                # DB, Redis, Vault, and App configuration
│   │   ├── controllers/           # Auth, Peers (WG & V2Ray), Nodes, ISP Presets
│   │   ├── services/              # WireGuard, V2Ray/Netmod Gen, Quota Enforcer, Bandwidth Sync
│   │   ├── middleware/            # JWT Auth & Quota Gates
│   │   └── index.ts               # Express server & background cron jobs
│   ├── Dockerfile                 # Multi-stage container build
│   └── package.json
├── edge-daemon/
│   ├── daemon.py                  # Python telemetry and dual-engine peer controller
│   └── systemd/wireguard-daemon.service
├── .github/
│   └── workflows/
│       ├── terraform-ci-cd.yml    # Terraform lint, security scan, plan & apply
│       └── backend-ci-cd.yml      # TypeScript build, Jest tests, and Docker push
└── docker-compose.yml             # Local complete stack orchestration
```

---

## 4. Quick Start: Local Development

### Step 1: Launch Local Services (PostgreSQL, Redis, Vault, Backend)
```bash
docker-compose up -d --build
```

### Step 2: Initialize HashiCorp Vault
```bash
chmod +x vault/init-vault.sh
./vault/init-vault.sh
```

### Step 3: Verify Health
```bash
curl http://localhost:4000/health
```

---

## 5. API Endpoints Reference

### 1. Authentication & Profile
- `POST /api/auth/register`: Create account & select subscription plan (`TIER_50GB`, `TIER_100GB`, `TIER_200GB`, `TIER_UNLIMITED`).
- `POST /api/auth/login`: Authenticate and obtain JWT token.
- `GET /api/auth/profile`: Get user profile and live real-time bandwidth usage.

### 2. Telecom ISP Presets (Dialog, Mobitel, Airtel, Hutch)
- `GET /api/isp/bug-hosts`: Retrieve verified ISP bug hosts:
  - Dialog: `v.whatsapp.net` (WhatsApp), `web.facebook.com` (Facebook), `zoom.us` (Zoom), `m.youtube.com` (YouTube).
  - Mobitel: `v.whatsapp.net`, `web.facebook.com`, `teams.microsoft.com`.

### 3. Device & Peer Management (WireGuard & V2Ray)
- `GET /api/peers`: List all active user devices.
- `POST /api/peers`: Provision a new device:
  ```json
  {
    "nodeId": "UUID-of-AWS-or-GCP-Node",
    "deviceName": "My-PC",
    "protocol": "V2RAY_VLESS",
    "bugHost": "v.whatsapp.net"
  }
  ```
  Returns `vless://` URI, `vmess://` URI, Netmod configuration JSON, and **QR code data URL**.
- `GET /api/peers/:peerId/config?format=netmod`: Download `.nm` file for Netmod PC.
- `GET /api/peers/:peerId/config?format=conf`: Download `.conf` file for WireGuard.
- `DELETE /api/peers/:peerId`: Revoke and teardown peer.

---

## 6. Multi-Cloud Terraform Deployment

```bash
cd terraform/environments/production
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform plan
terraform apply
```


