# Enterprise Multi-Cloud Telecom VPN & Edge Control Plane

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)](https://redis.io/)
[![HashiCorp Vault](https://img.shields.io/badge/Vault-1.15-000000?logo=vault&logoColor=white)](https://www.vaultproject.io/)
[![Xray-Core](https://img.shields.io/badge/Xray--Core-VLESS-1E90FF)](https://github.com/XTLS/Xray-core)
[![WireGuard](https://img.shields.io/badge/WireGuard-Kernel-88171A?logo=wireguard&logoColor=white)](https://www.wireguard.com/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)

A high-performance, commercial-grade dual-protocol VPN control plane and edge routing platform designed for multi-cloud infrastructure (**GCP**, **AWS**, **Azure**). Engineered for both line-rate raw throughput and **ISP Social Package SNI Tunneling** (Dialog, Mobitel, Airtel, Hutch: WhatsApp, Facebook, YouTube, Zoom, MS Teams bypass) with real-time bandwidth quota enforcement, dynamic secret management, live WebSocket telemetry, and an enterprise web administration portal.

---

## Table of Contents
1. [Architecture & Traffic Flow](#1-architecture--traffic-flow)
2. [Key Features](#2-key-features)
3. [Supported Protocols & Client Applications](#3-supported-protocols--client-applications)
4. [Telecom ISP Bug Hosts & SNI Presets](#4-telecom-isp-bug-hosts--sni-presets)
5. [Web Administration & Onboarding Portal](#5-web-administration--onboarding-portal)
6. [Repository Structure](#6-repository-structure)
7. [Quick Start: Local Development](#7-quick-start-local-development)
8. [Edge Gateway VM Setup (Production)](#8-edge-gateway-vm-setup-production)
9. [REST API & Telemetry Reference](#9-rest-api--telemetry-reference)
10. [Anti-DPI & Clean IP Rotation System](#10-anti-dpi--clean-ip-rotation-system)
11. [Environment Configuration Reference](#11-environment-configuration-reference)
12. [Security & WAF Hardening](#12-security--waf-hardening)

---

## 1. Architecture & Traffic Flow

```
                      ┌────────────────────────────────────────────────────────┐
                      │                     Clients / Apps                     │
                      │ • iOS / macOS: V2Box, NPV Tunnel                       │
                      │ • Android: v2rayNG, Netmod Syna, HTTP Injector         │
                      │ • Windows: Netmod PC (.nm)                             │
                      │ • WireGuard Client (PC / Mobile / Router)              │
                      └───────────────────────────┬────────────────────────────┘
                                                  │
                   ┌──────────────────────────────┴───────────────────────────────┐
                   │ (Raw UDP:51820)                                               │ (TCP:443 Spoofed SNI + TLS)
                   │ WireGuard Line-Rate Tunnel                                    │ Social Package SNI Tunnel
                   ▼                                                               ▼
         ┌─────────────────────────────────────────────────────────────────────────────────┐
         │                  Multi-Cloud Edge Gateways (GCP / AWS / Azure)                  │
         │  • Kernel WireGuard (UDP:51820) + BBR TCP Congestion Control                    │
         │  • Xray-Core VLESS/VMess WebSocket Server (TCP:443 + TLS)                       │
         │  • Edge Telemetry & Management Daemon (Port 8443)                               │
         └────────────────────────────────────────┬────────────────────────────────────────┘
                                                  │
                                                  │ Multi-Cloud Egress NAT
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
                                                            │
                                                  ┌─────────▼──────────┐
                                                  │  HashiCorp Vault   │
                                                  │ (Secrets & Transit)│
                                                  └────────────────────┘
```

---

## 2. Key Features

- **Dual-Protocol Engine**:
  - **WireGuard**: Kernel-space UDP 51820 tunnel for minimal latency and high-speed gaming.
  - **Xray / VLESS over WebSocket + TLS (TCP 443)**: Bypasses Deep Packet Inspection (DPI) and leverages zero-rated telecom bundles.
- **Real-Time Bandwidth & Sub-Second Quota Enforcement**:
  - In-memory atomic Redis counters monitor byte consumption in real-time.
  - Automatic peer deactivation and firewall gating upon exceeding monthly quotas.
  - Background cron flushes aggregated metrics to PostgreSQL every 2 minutes.
  - Periodic automated 30-day subscription expiration sweeper.
- **Enterprise Web Control Portal**:
  - Instant client onboarding with QR code and multi-platform config generation.
  - Live WebSocket telemetry streaming with animated bandwidth gauges.
  - Full client roster management (tunnels, plans, suspension, deletion).
  - Dynamic subscription package manager (LKR/USD pricing, limits, speed tiers).
  - Infrastructure financial metrics (MRR, compute & egress cost, profit margins).
- **Anti-ISP Block Resilience & Zero-Downtime Clean IP Rotation**:
  - Automated public IPv4 rotation on cloud nodes when telecom operators apply DPI throttling or blocks.
- **Dynamic Secrets Management**:
  - HashiCorp Vault integration with Transit encryption and policy-driven access controls.
- **Cloudflare WAF & Security Hardening**:
  - Direct IP access restrictions and Cloudflare reverse proxy support.
  - Rate limiting, Helmet HTTP security headers, and JWT role-based access.

---

## 3. Supported Protocols & Client Applications

| Platform | Recommended Client | Supported Formats | Setup Instructions |
| :--- | :--- | :--- | :--- |
| **Apple iOS** | **V2Box** / **NPV Tunnel** | `vless://` URI, QR Code | Scan QR code or copy `vless://` URI into V2Box, enable TLS, set SNI to selected bug host. |
| **Android** | **v2rayNG** / **Netmod Syna** | `vless://` URI, QR Code, `.nm` | Tap `+` -> Import config from Clipboard or scan QR code. |
| **Windows** | **Netmod PC** / **v2rayN** | `.nm` Profile, `vless://` URI | Download `.nm` file from portal and double-click to import into Netmod PC. |
| **macOS** | **V2Box** / **Clash Verge** | `vless://` URI, QR Code | Import VLESS URL directly into V2Box or Clash Verge. |
| **Universal** | **WireGuard Official App** | `.conf` File, QR Code | Download `.conf` or scan QR code in WireGuard mobile/desktop app. |

---

## 4. Telecom ISP Bug Hosts & SNI Presets

Pre-configured and verified SNI bug hosts for Sri Lankan telecom service providers:

| Telecom Operator | Supported Package | Bug Host Domain (SNI) | Target Port / Protocol |
| :--- | :--- | :--- | :--- |
| **Dialog Axiata** | WhatsApp Unlimited | `v.whatsapp.net` | `443` (VLESS + WS + TLS) |
| **Dialog Axiata** | Facebook Unlimited | `web.facebook.com` | `443` (VLESS + WS + TLS) |
| **Dialog Axiata** | YouTube Unlimited | `m.youtube.com` | `443` (VLESS + WS + TLS) |
| **Dialog Axiata** | Zoom / Work Package | `images.zoom.us` | `443` (VLESS + WS + TLS) |
| **Mobitel (SLTMobitel)** | WhatsApp Unlimited | `v.whatsapp.net` | `443` (VLESS + WS + TLS) |
| **Mobitel (SLTMobitel)** | Facebook Unlimited | `web.facebook.com` | `443` (VLESS + WS + TLS) |
| **Mobitel (SLTMobitel)** | MS Teams Package | `teams.microsoft.com` | `443` (VLESS + WS + TLS) |
| **Airtel / Hutch** | Social & YouTube Packs | `v.whatsapp.net`, `m.youtube.com` | `443` (VLESS + WS + TLS) |
| **Custom SNI** | Custom Bug Host | *User Configurable* | `443` (VLESS + WS + TLS) |

---

## 5. Web Administration & Onboarding Portal

The control plane includes a modern, high-performance web portal designed for rapid client onboarding, real-time telemetry streaming, and automated multi-cloud edge gateway operations.

```
web-portal/
├── index.html       # Single-Page App structure & modal workflows
├── styles.css       # Clean, modern design system
├── app.js           # Frontend logic, WebSocket streaming & API integration
├── sw.js            # PWA Service Worker for offline resilience
└── manifest.json    # Progressive Web App manifest
```

### 1. Client Onboarding & Tunnel Provisioning Wizard
Provision new client credentials with 1-click generation of QR codes, `vless://` URI strings, and downloadable configuration profiles for iOS (V2Box), Android (v2rayNG), Windows (Netmod `.nm`), and macOS. Configure custom ISP Bug Hosts and Cloudflare CDN domain overrides.

![Client Onboarding Wizard](docs/screenshots/01-onboarding-wizard.png)

---

### 2. Subscription Data Packages Manager
Full CRUD management for commercial subscription tiers in LKR/USD. Configure data quotas (e.g., 100GB, 200GB, 300GB, Unlimited), simultaneous device limits, speed limits, and activation status.

![Subscription Data Packages Manager](docs/screenshots/02-data-packages.png)

---

### 3. Real-Time Bandwidth & Live Telemetry
Sub-second telemetry streaming powered by WebSockets and Redis in-memory atomic counters. Monitor monthly data cap consumption, remaining quota, active subscribers, and per-client live usage.

![Real-Time Bandwidth Telemetry](docs/screenshots/03-live-bandwidth-telemetry.png)

---

### 4. Infrastructure & Financial Cost Monitor (Anti-DPI Clean IP Rotation)
Real-time cloud infrastructure cost analytics, Monthly Recurring Revenue (MRR), unit egress tracking, and gross profit margins. Includes the **ISP Anti-DPI Resilience System** allowing zero-downtime **Rotate Clean IP** on edge gateways when telecom operators apply DPI throttling or IP blocks.

![Infrastructure & Cost Monitor with Anti-DPI IP Rotation](docs/screenshots/04-infra-cost-monitor.png)

---

## 6. Repository Structure

```
.
├── backend/                       # Node.js + TypeScript Control Plane API
│   ├── src/
│   │   ├── config/                # PostgreSQL, Redis, HashiCorp Vault configs
│   │   ├── controllers/           # Auth, Peers, Nodes, ISP, Metrics, Plans
│   │   ├── middleware/            # JWT Auth, Rate Limiter, Quota Gates
│   │   ├── models/                # TypeScript Interfaces & Data Models
│   │   ├── services/              # Bandwidth, Quota Enforcer, V2Ray, WebSocket, Vault
│   │   └── index.ts               # Server bootstrap & cron scheduler
│   ├── Dockerfile                 # Multi-stage production container build
│   ├── package.json
│   └── tsconfig.json
├── database/                      # Database DDL & Seed scripts
│   ├── migrations/
│   │   └── 001_initial_schema.sql # Core PostgreSQL tables (Users, Peers, Nodes, Plans)
│   └── seeds/
│       └── 001_seed_tiers.sql     # Default subscription plans & ISP presets
├── edge-daemon/                   # Node Telemetry & Sync Daemon
│   ├── daemon.py                  # Python telemetry service & Xray RPC agent
│   └── systemd/
│       └── wireguard-daemon.service
├── scripts/
│   └── setup_single_vm.sh         # All-in-one Edge Gateway VM bootstrap script
├── terraform/                     # Multi-Cloud Infrastructure as Code
│   ├── environments/production/   # Terraform production root
│   └── modules/gcp_control_plane/ # GCP compute & networking modules
├── vault/                         # HashiCorp Vault policies & initialization
│   ├── config/vault-policy.hcl
│   └── init-vault.sh
├── web-portal/                    # Static SPA Frontend Dashboard
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   ├── sw.js
│   └── manifest.json
├── docker-compose.yml             # Local complete stack orchestration
└── README.md
```

---

## 7. Quick Start: Local Development

### Prerequisites
- [Docker](https://docs.docker.com/get-docker/) & [Docker Compose](https://docs.docker.com/compose/install/)
- Node.js 18+ (for local backend development)

### Step 1: Clone and Start Containers
```bash
git clone https://github.com/your-org/telecom-vpn-platform.git
cd telecom-vpn-platform

# Spin up PostgreSQL, Redis, Vault, and Backend
docker-compose up -d --build
```

### Step 2: Initialize HashiCorp Vault
```bash
chmod +x vault/init-vault.sh
./vault/init-vault.sh
```

### Step 3: Verify Running Services
```bash
# Check Backend Health Endpoint
curl http://localhost:4000/health

# Open Web Portal in Browser
open http://localhost:4000
```

---

## 8. Edge Gateway VM Setup (Production)

To deploy an Edge Gateway on a fresh Ubuntu 22.04/24.04 VM (GCP Compute Engine, AWS EC2, or Azure VM):

```bash
# SSH into your Edge VM
ssh root@<YOUR_VM_PUBLIC_IP>

# Download and execute the automated setup script
curl -fsSL https://raw.githubusercontent.com/your-org/telecom-vpn-platform/main/scripts/setup_single_vm.sh | sudo bash
```

### What `setup_single_vm.sh` configures:
1. Enables **BBR TCP Congestion Control** and optimized kernel socket buffers (`/etc/sysctl.d/99-v2ray-bbr.conf`).
2. Configures `iptables` NAT masquerade forwarding for line-rate egress.
3. Installs official **Xray-Core** and sets up VLESS WebSocket + TLS on Port 443 with self-signed SNI certificates.
4. Deploys the **Edge Telemetry Daemon** on Port 8443 with systemd management (`vpn-edge-daemon.service`).

---

## 9. REST API & Telemetry Reference

### Authentication & Profile
| Method | Endpoint | Description | Auth Required |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/register` | Register new user account | No |
| `POST` | `/api/auth/login` | Authenticate user & retrieve JWT | No |
| `GET` | `/api/auth/profile` | Retrieve active user profile & usage | Bearer Token |

### Device & Peer Management (WireGuard & V2Ray)
| Method | Endpoint | Description | Auth Required |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/peers` | List active user devices and configs | Bearer Token |
| `POST` | `/api/peers` | Provision new device tunnel & generate keys | Bearer Token |
| `GET` | `/api/peers/:peerId/config` | Download `.conf` or `.nm` config file | Bearer Token |
| `DELETE`| `/api/peers/:peerId` | Revoke device access and remove peer | Bearer Token |

### Admin & Infrastructure Management
| Method | Endpoint | Description | Auth Required |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/admin/metrics` | Get live MRR, bandwidth, and cost stats | No / Internal |
| `GET` | `/api/admin/clients` | List all registered clients and tunnels | No / Internal |
| `POST` | `/api/admin/onboard` | Admin one-click client provisioning | No / Internal |
| `POST` | `/api/admin/clients/:id/tunnels` | Add additional tunnel to client | No / Internal |
| `POST` | `/api/admin/clients/:id/toggle-status` | Enable or suspend client account | No / Internal |
| `PUT` | `/api/admin/clients/:id/subscription` | Update client plan tier / cap | No / Internal |
| `DELETE`| `/api/admin/clients/:id` | Completely remove client and tunnels | No / Internal |
| `GET` | `/api/admin/plans` | List all subscription data packages | No / Internal |
| `POST` | `/api/admin/plans` | Create a new subscription package | No / Internal |
| `PUT` | `/api/admin/plans/:planId` | Modify existing subscription package | No / Internal |
| `DELETE`| `/api/admin/plans/:planId` | Delete subscription package | No / Internal |
| `POST` | `/api/nodes/:nodeId/rotate-ip` | Trigger clean public IP rotation | No / Internal |

### Nodes & Telemetry
| Method | Endpoint | Description | Auth Required |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/nodes` | List all registered multi-cloud nodes | No |
| `POST` | `/api/nodes/telemetry` | Ingest real-time byte counters from daemons | Node Secret |
| `GET` | `/api/isp/bug-hosts` | List supported ISP bug host domains | No |
| `GET` | `/health` | Service health status (DB, Redis, Vault) | No |

---

## 10. Anti-DPI & Clean IP Rotation System

When telecom operators throttle or block gateway IP addresses, the control plane enables seamless, zero-downtime public IP reallocation:

1. Admin triggers **Rotate Server Public IP** from the Infrastructure Monitor.
2. The control plane calls cloud provider APIs (GCP Cloud Compute / AWS EC2) to release the flagged IP and bind a fresh regional IPv4 address.
3. Node records in PostgreSQL are updated automatically.
4. Client endpoints dynamically resolve the new IP address on subsequent connections without recreating client keys.

---

## 11. Environment Configuration Reference

| Variable | Description | Default Value |
| :--- | :--- | :--- |
| `PORT` | API server listening port | `4000` |
| `NODE_ENV` | Application environment (`development` / `production`) | `production` |
| `POSTGRES_HOST` | PostgreSQL hostname | `postgres` / `localhost` |
| `POSTGRES_PORT` | PostgreSQL port | `5432` |
| `POSTGRES_DB` | PostgreSQL database name | `vpndb` |
| `POSTGRES_USER` | PostgreSQL username | `postgres_admin` |
| `POSTGRES_PASSWORD` | PostgreSQL password | `secure_admin_password` |
| `REDIS_HOST` | Redis hostname | `redis` / `localhost` |
| `REDIS_PORT` | Redis port | `6379` |
| `VAULT_ADDR` | HashiCorp Vault API address | `http://vault:8200` |
| `VAULT_TOKEN` | Vault access token | `root` |
| `VAULT_ENABLED` | Toggle Vault secrets backend | `true` |
| `JWT_SECRET` | Secret key for signing JWT tokens | `<random-hex-string>` |
| `NODE_API_SECRET` | Secret key for edge node daemon communication | `<random-node-secret>` |

---

## 12. Security & WAF Hardening

- **Direct IP Mitigation**: Requests made directly to the server's public IP without passing through the official dashboard domain or Cloudflare WAF proxy are rejected with HTTP 403 Forbidden.
- **Rate Limiting**: Express rate limiter protects API endpoints against brute force attacks.
- **Encrypted Secret Storage**: User private keys and credentials can be encrypted at rest via HashiCorp Vault Transit engine.
- **Isolated Edge Daemons**: Edge daemons authenticate with the control plane using secure Bearer tokens over internal network interfaces or HTTPS.

---

## License

This project is licensed under the [MIT License](LICENSE).
