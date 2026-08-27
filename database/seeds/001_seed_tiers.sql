-- ==============================================================================
-- Seeds: Subscription Plans, Edge Nodes, and ISP Bug Hosts Presets
-- ==============================================================================

-- 1. Insert Standard Commercial Subscription Tiers (NitroNet Packages)
INSERT INTO subscription_plans (code, name, description, price_cents, currency, data_cap_bytes, max_devices, max_speed_mbps, is_active)
VALUES
    ('TIER_100GB', '100GB Plan', 'High Speed Stable Connection with 100GB monthly data limit', 300, 'LKR', 107374182400, 3, 100, TRUE),
    ('TIER_200GB', '200GB Plan', 'High Speed Stable Connection with 200GB monthly data limit', 400, 'LKR', 214748364800, 5, 200, TRUE),
    ('TIER_300GB', '300GB Plan', 'High Speed Stable Connection with 300GB monthly data limit', 500, 'LKR', 322122547200, 10, 500, TRUE),
    ('TIER_UNLIMITED', 'Unlimited GB Plan', 'High Speed Stable Connection with Unlimited unthrottled bandwidth', 600, 'LKR', 0, 25, NULL, TRUE)
ON CONFLICT (code) DO UPDATE
SET name = EXCLUDED.name,
    description = EXCLUDED.description,
    price_cents = EXCLUDED.price_cents,
    currency = EXCLUDED.currency,
    data_cap_bytes = EXCLUDED.data_cap_bytes,
    max_devices = EXCLUDED.max_devices,
    is_active = EXCLUDED.is_active;

UPDATE subscription_plans SET is_active = FALSE WHERE code = 'TIER_50GB';

-- 2. Insert Telecom ISP Bug Host Presets (Airtel, Dialog, Mobitel, HUTCH)
INSERT INTO isp_bug_hosts (isp_name, package_name, bug_host, sni_server_name, ws_path, recommended_protocol)
VALUES
    ('Dialog', 'Dialog WhatsApp Unlimited', 'v.whatsapp.net', 'v.whatsapp.net', '/vpn-ws', 'V2RAY_VLESS'),
    ('Dialog', 'Dialog Facebook / Messenger Unlimited', 'web.facebook.com', 'web.facebook.com', '/vpn-ws', 'V2RAY_VLESS'),
    ('Dialog', 'Dialog Zoom / Work / E-Learning', 'zoom.us', 'zoom.us', '/vpn-ws', 'V2RAY_VLESS'),
    ('Dialog', 'Dialog YouTube Unlimited', 'm.youtube.com', 'm.youtube.com', '/vpn-ws', 'V2RAY_VLESS'),
    ('Mobitel', 'Mobitel WhatsApp Unlimited', 'v.whatsapp.net', 'v.whatsapp.net', '/vpn-ws', 'V2RAY_VLESS'),
    ('Mobitel', 'Mobitel Facebook Unlimited', 'web.facebook.com', 'web.facebook.com', '/vpn-ws', 'V2RAY_VLESS'),
    ('Mobitel', 'Mobitel YouTube Unlimited', 'm.youtube.com', 'm.youtube.com', '/vpn-ws', 'V2RAY_VLESS'),
    ('Mobitel', 'Mobitel MS Teams / Work Package', 'teams.microsoft.com', 'teams.microsoft.com', '/vpn-ws', 'V2RAY_VLESS'),
    ('Airtel', 'Airtel Social Unlimited (WhatsApp/FB)', 'v.whatsapp.net', 'v.whatsapp.net', '/vpn-ws', 'V2RAY_VLESS'),
    ('Airtel', 'Airtel YouTube Unlimited', 'm.youtube.com', 'm.youtube.com', '/vpn-ws', 'V2RAY_VLESS'),
    ('Hutch', 'Hutch Social Unlimited (WhatsApp/FB/TikTok)', 'v.whatsapp.net', 'v.whatsapp.net', '/vpn-ws', 'V2RAY_VLESS'),
    ('Hutch', 'Hutch Non-Stop YouTube / Social', 'm.youtube.com', 'm.youtube.com', '/vpn-ws', 'V2RAY_VLESS'),
    ('Generic', 'Direct Cloud Full-Tunnel (No Bug Host)', 'direct', '', '/vpn-ws', 'WIREGUARD')
ON CONFLICT DO NOTHING;

-- 3. Insert Active Deployed GCP Single All-in-One Node
INSERT INTO vpn_nodes (name, provider, region, public_ip, wireguard_port, wireguard_public_key, v2ray_port, internal_subnet, daemon_api_endpoint)
VALUES
    ('gcp-asia-southeast1-node-01', 'GCP', 'asia-southeast1', '34.124.146.50'::INET, 51820, '8bK2P...dummyPublicKeyGCP1...', 443, '10.8.2.0/24'::CIDR, 'http://172.17.0.1:8443')
ON CONFLICT (wireguard_public_key) DO UPDATE
SET public_ip = EXCLUDED.public_ip, daemon_api_endpoint = EXCLUDED.daemon_api_endpoint;
