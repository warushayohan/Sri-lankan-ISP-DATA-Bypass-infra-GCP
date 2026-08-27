-- ==============================================================================
-- Schema: Commercial Multi-Cloud WireGuard & V2Ray/SNI VPN Platform
-- Database: PostgreSQL 14+
-- Description: Users, Subscription Tiers, Edge Nodes, Peers (WireGuard & V2Ray), ISP Bug Hosts, Bandwidth Audit
-- ==============================================================================

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "citext";

-- Custom Types / ENUMs
DO $$ BEGIN
    CREATE TYPE user_status AS ENUM ('ACTIVE', 'SUSPENDED', 'PENDING_VERIFICATION', 'QUOTA_EXCEEDED');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE subscription_status AS ENUM ('ACTIVE', 'EXPIRED', 'CANCELLED', 'PAST_DUE', 'QUOTA_DEPLETED');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE cloud_provider AS ENUM ('AWS', 'GCP', 'AZURE', 'ON_PREM');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE node_status AS ENUM ('ONLINE', 'OFFLINE', 'MAINTENANCE', 'DRAINING');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE peer_status AS ENUM ('ACTIVE', 'DISABLED', 'REVOKED', 'QUOTA_LOCKED');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE tunnel_protocol AS ENUM ('WIREGUARD', 'V2RAY_VLESS', 'V2RAY_VMESS', 'SSH_INJECTOR');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- -----------------------------------------------------------------------------
-- 1. USERS TABLE
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email CITEXT UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    full_name VARCHAR(120),
    status user_status NOT NULL DEFAULT 'ACTIVE',
    vault_entity_id VARCHAR(100),
    is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 2. SUBSCRIPTION PLANS (Tiers: 50GB, 100GB, 200GB, Unlimited)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS subscription_plans (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    code VARCHAR(50) UNIQUE NOT NULL, -- e.g., 'TIER_50GB', 'TIER_100GB', 'TIER_200GB', 'TIER_UNLIMITED'
    name VARCHAR(100) NOT NULL,
    description TEXT,
    price_cents INTEGER NOT NULL DEFAULT 0,
    currency VARCHAR(3) NOT NULL DEFAULT 'USD',
    data_cap_bytes BIGINT NOT NULL, -- in bytes: 100GB = 107374182400, 0 = Unlimited
    max_devices INTEGER NOT NULL DEFAULT 3,
    max_speed_mbps INTEGER DEFAULT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 3. USER SUBSCRIPTIONS
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_subscriptions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id UUID NOT NULL REFERENCES subscription_plans(id),
    status subscription_status NOT NULL DEFAULT 'ACTIVE',
    billing_cycle_start TIMESTAMPTZ NOT NULL,
    billing_cycle_end TIMESTAMPTZ NOT NULL,
    auto_renew BOOLEAN NOT NULL DEFAULT TRUE,
    rollover_bytes BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 4. ISP BUG HOSTS PRESETS (Dialog, Mobitel, Airtel, Hutch Social Packages)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS isp_bug_hosts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    isp_name VARCHAR(50) NOT NULL, -- 'Dialog', 'Mobitel', 'Airtel', 'Hutch', 'Generic'
    package_name VARCHAR(100) NOT NULL, -- 'WhatsApp Unlimited', 'Facebook Unlimited', 'Zoom / Work', 'YouTube'
    bug_host VARCHAR(255) NOT NULL, -- 'v.whatsapp.net', 'web.facebook.com', 'zoom.us'
    sni_server_name VARCHAR(255) NOT NULL,
    ws_path VARCHAR(100) NOT NULL DEFAULT '/vpn-ws',
    recommended_protocol tunnel_protocol NOT NULL DEFAULT 'V2RAY_VLESS',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 5. MULTI-CLOUD VPN EDGE NODES (AWS / GCP / AZURE)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vpn_nodes (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(100) NOT NULL,
    provider cloud_provider NOT NULL,
    region VARCHAR(50) NOT NULL,
    public_ip INET NOT NULL,
    wireguard_port INTEGER NOT NULL DEFAULT 51820,
    wireguard_public_key VARCHAR(64) NOT NULL UNIQUE,
    v2ray_port INTEGER NOT NULL DEFAULT 443,
    internal_subnet CIDR NOT NULL, -- '10.8.1.0/24'
    dns_servers INET[] DEFAULT ARRAY['1.1.1.1'::INET, '1.0.0.1'::INET],
    max_peers INTEGER NOT NULL DEFAULT 1000,
    current_active_peers INTEGER NOT NULL DEFAULT 0,
    status node_status NOT NULL DEFAULT 'ONLINE',
    is_drain_mode BOOLEAN NOT NULL DEFAULT FALSE,
    daemon_api_endpoint VARCHAR(255) NOT NULL,
    last_heartbeat TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 6. VPN PEERS (Supports WireGuard & V2Ray/Xray SNI Tunneling)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vpn_peers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    node_id UUID NOT NULL REFERENCES vpn_nodes(id) ON DELETE RESTRICT,
    device_name VARCHAR(100) NOT NULL,
    protocol tunnel_protocol NOT NULL DEFAULT 'WIREGUARD',
    
    -- WireGuard Attributes
    client_public_key VARCHAR(64) UNIQUE,
    preshared_key_vault_ref VARCHAR(255),
    assigned_internal_ip INET UNIQUE, -- '10.8.1.5/32'

    -- V2Ray / SNI Bug Host Attributes
    v2ray_uuid UUID UNIQUE,
    bug_host VARCHAR(255), -- e.g. 'v.whatsapp.net'
    ws_path VARCHAR(100) DEFAULT '/vpn-ws',
    tls_sni VARCHAR(255),
    server_address VARCHAR(255), -- Cloudflare domain or custom host override

    status peer_status NOT NULL DEFAULT 'ACTIVE',
    last_handshake_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_user_device UNIQUE(user_id, device_name)
);

-- -----------------------------------------------------------------------------
-- 7. BANDWIDTH CYCLE USAGE & AGGREGATE LOGS
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bandwidth_cycle_usage (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subscription_id UUID NOT NULL REFERENCES user_subscriptions(id) ON DELETE CASCADE,
    cycle_start TIMESTAMPTZ NOT NULL,
    cycle_end TIMESTAMPTZ NOT NULL,
    bytes_downloaded BIGINT NOT NULL DEFAULT 0,
    bytes_uploaded BIGINT NOT NULL DEFAULT 0,
    total_bytes_used BIGINT GENERATED ALWAYS AS (bytes_downloaded + bytes_uploaded) STORED,
    is_cap_exceeded BOOLEAN NOT NULL DEFAULT FALSE,
    cap_exceeded_at TIMESTAMPTZ,
    last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_user_cycle UNIQUE(user_id, cycle_start, cycle_end)
);

CREATE TABLE IF NOT EXISTS bandwidth_snapshots (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    peer_id UUID NOT NULL REFERENCES vpn_peers(id) ON DELETE CASCADE,
    node_id UUID NOT NULL REFERENCES vpn_nodes(id) ON DELETE CASCADE,
    bytes_rx BIGINT NOT NULL,
    bytes_tx BIGINT NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- INDEXES
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_user_subs_user_status ON user_subscriptions(user_id, status);
CREATE INDEX IF NOT EXISTS idx_vpn_peers_pubkey ON vpn_peers(client_public_key);
CREATE INDEX IF NOT EXISTS idx_vpn_peers_uuid ON vpn_peers(v2ray_uuid);
CREATE INDEX IF NOT EXISTS idx_vpn_peers_user_id ON vpn_peers(user_id);
CREATE INDEX IF NOT EXISTS idx_vpn_peers_node_status ON vpn_peers(node_id, status);
CREATE INDEX IF NOT EXISTS idx_vpn_nodes_provider_status ON vpn_nodes(provider, status);
CREATE INDEX IF NOT EXISTS idx_isp_bug_hosts_isp ON isp_bug_hosts(isp_name, is_active);
CREATE INDEX IF NOT EXISTS idx_bw_cycle_user ON bandwidth_cycle_usage(user_id, is_cap_exceeded);

-- -----------------------------------------------------------------------------
-- TRIGGERS
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION update_timestamp_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER update_users_timestamp
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION update_timestamp_column();

CREATE TRIGGER update_subs_timestamp
    BEFORE UPDATE ON user_subscriptions
    FOR EACH ROW EXECUTE FUNCTION update_timestamp_column();

CREATE TRIGGER update_nodes_timestamp
    BEFORE UPDATE ON vpn_nodes
    FOR EACH ROW EXECUTE FUNCTION update_timestamp_column();

CREATE TRIGGER update_peers_timestamp
    BEFORE UPDATE ON vpn_peers
    FOR EACH ROW EXECUTE FUNCTION update_timestamp_column();
