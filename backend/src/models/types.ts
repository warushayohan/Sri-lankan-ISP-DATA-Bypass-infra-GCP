// ==============================================================================
// Domain Models & Types for Commercial Multi-Protocol VPN Platform
// ==============================================================================

export type UserStatus = 'ACTIVE' | 'SUSPENDED' | 'PENDING_VERIFICATION' | 'QUOTA_EXCEEDED';
export type SubscriptionStatus = 'ACTIVE' | 'EXPIRED' | 'CANCELLED' | 'PAST_DUE' | 'QUOTA_DEPLETED';
export type CloudProvider = 'AWS' | 'GCP' | 'AZURE' | 'ON_PREM';
export type NodeStatus = 'ONLINE' | 'OFFLINE' | 'MAINTENANCE' | 'DRAINING';
export type PeerStatus = 'ACTIVE' | 'DISABLED' | 'REVOKED' | 'QUOTA_LOCKED';
export type TunnelProtocol = 'WIREGUARD' | 'V2RAY_VLESS' | 'V2RAY_VMESS' | 'SSH_INJECTOR';

export interface User {
  id: string;
  email: string;
  password_hash: string;
  full_name?: string;
  status: UserStatus;
  vault_entity_id?: string;
  is_admin: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface SubscriptionPlan {
  id: string;
  code: string;
  name: string;
  description?: string;
  price_cents: number;
  currency: string;
  data_cap_bytes: number; // 0 for unlimited, or e.g., 107374182400 (100GB)
  max_devices: number;
  max_speed_mbps?: number | null;
  is_active: boolean;
  created_at: Date;
}

export interface UserSubscription {
  id: string;
  user_id: string;
  plan_id: string;
  status: SubscriptionStatus;
  billing_cycle_start: Date;
  billing_cycle_end: Date;
  auto_renew: boolean;
  rollover_bytes: number;
  created_at: Date;
  updated_at: Date;
  plan?: SubscriptionPlan;
}

export interface ISPBugHost {
  id: string;
  isp_name: string;
  package_name: string;
  bug_host: string;
  sni_server_name: string;
  ws_path: string;
  recommended_protocol: TunnelProtocol;
  is_active: boolean;
}

export interface VPNNode {
  id: string;
  name: string;
  provider: CloudProvider;
  region: string;
  public_ip: string;
  wireguard_port: number;
  wireguard_public_key: string;
  v2ray_port: number;
  internal_subnet: string;
  dns_servers: string[];
  max_peers: number;
  current_active_peers: number;
  status: NodeStatus;
  is_drain_mode: boolean;
  daemon_api_endpoint: string;
  last_heartbeat?: Date;
  created_at: Date;
  updated_at: Date;
}

export interface VPNPeer {
  id: string;
  user_id: string;
  node_id: string;
  device_name: string;
  protocol: TunnelProtocol;
  
  // WireGuard Specific
  client_public_key?: string | null;
  preshared_key_vault_ref?: string | null;
  assigned_internal_ip?: string | null;

  // V2Ray / SNI Specific
  v2ray_uuid?: string | null;
  bug_host?: string | null;
  ws_path?: string | null;
  tls_sni?: string | null;

  status: PeerStatus;
  last_handshake_at?: Date;
  created_at: Date;
  updated_at: Date;
}

export interface PeerTelemetryDelta {
  public_key: string; // Used for WireGuard PubKey or V2Ray UUID
  delta_rx: number;
  delta_tx: number;
  total_rx: number;
  total_tx: number;
}

export interface NodeTelemetryPayload {
  node_id: string;
  timestamp: number;
  peers: PeerTelemetryDelta[];
}

export interface BandwidthUsageSummary {
  userId: string;
  usedBytes: number;
  capBytes: number;
  percentageUsed: number;
  isCapExceeded: boolean;
  remainingBytes: number;
}

export interface WireGuardClientConfig {
  protocol: 'WIREGUARD';
  privateKey: string;
  publicKey: string;
  presharedKey?: string;
  assignedIp: string;
  dns: string[];
  serverEndpoint: string;
  serverPublicKey: string;
  allowedIps: string[];
  rawConfigFile: string;
  qrCodeDataUrl?: string;
}

export interface V2RayClientConfig {
  protocol: 'V2RAY_VLESS' | 'V2RAY_VMESS';
  uuid: string;
  serverAddress: string;
  port: number;
  wsPath: string;
  sni: string;
  bugHost: string;
  vlessUri: string;
  vmessUri?: string;
  netmodConfigJson: string; // Netmod Syna PC & Android (.nm)
  npvtConfig: string; // NPV Tunnel for iOS (.npvt)
  clashConfigYaml: string; // Clash Meta for Windows / Mac / Linux / Android
  linuxXrayConfigJson: string; // Native Xray JSON for Linux / Mac
  httpInjectorPayload: string; // HTTP Injector for Android (.ehi)
  qrCodeDataUrl: string;
}
