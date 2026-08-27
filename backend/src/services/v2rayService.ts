// ==============================================================================
// Multi-Platform V2Ray & ISP Social Package Tunneling Service
// Generates Configurations for:
// - Apple iOS: NPV Tunnel (.npvt), Shadowrocket, Streisand, V2Box
// - Android: v2rayNG, HTTP Injector (.ehi), Netmod (.nm), NekoBox
// - Windows PC: Netmod Syna (.nm), v2rayN, Clash Meta (.yaml)
// - macOS: V2Box, FoXray, Clash Verge, Xray CLI
// - Linux: Native Xray/V2Ray client (config.json), Clash Meta
// ==============================================================================
import crypto from 'crypto';
import axios from 'axios';
import QRCode from 'qrcode';
import { db } from '../config/database';
import { config } from '../config/index';
import { VPNNode, VPNPeer, V2RayClientConfig } from '../models/types';

export class V2RayService {
  public static generateUuid(): string {
    return crypto.randomUUID();
  }

  /**
   * 1. VLESS Universal URI (v2rayNG, NekoBox, Streisand, Shadowrocket, V2Box)
   */
  public static buildVlessUri(params: {
    uuid: string;
    serverAddress: string;
    port: number;
    wsPath: string;
    sni: string;
    host?: string;
    profileName: string;
  }): string {
    const encodedPath = encodeURIComponent(params.wsPath);
    const encodedSni = encodeURIComponent(params.sni);
    const hostVal = params.host !== undefined ? encodeURIComponent(params.host) : encodedSni;
    const encodedTag = encodeURIComponent(params.profileName);

    return `vless://${params.uuid}@${params.serverAddress}:${params.port}?type=ws&security=tls&alpn=http%2F1.1&encryption=none&fp=chrome&path=${encodedPath}&host=${hostVal}&sni=${encodedSni}&allowInsecure=1#${encodedTag}`;
  }

  /**
   * 2. VMess Base64 URI (Legacy Clients)
   */
  public static buildVmessUri(params: {
    uuid: string;
    serverAddress: string;
    port: number;
    wsPath: string;
    sni: string;
    bugHost: string;
    profileName: string;
  }): string {
    const vmessObj = {
      v: '2',
      ps: params.profileName,
      add: params.serverAddress,
      port: params.port.toString(),
      id: params.uuid,
      aid: '0',
      scy: 'auto',
      net: 'ws',
      type: 'none',
      host: params.bugHost,
      path: params.wsPath,
      tls: 'tls',
      sni: params.sni,
      alpn: '',
    };
    return `vmess://${Buffer.from(JSON.stringify(vmessObj)).toString('base64')}`;
  }

  /**
   * 3. Netmod Syna Configuration (.nm) for Windows PC & Android
   */
  public static buildNetmodConfig(params: {
    uuid: string;
    serverAddress: string;
    port: number;
    wsPath: string;
    sni: string;
    bugHost: string;
    profileName: string;
  }): string {
    const netmodObj = {
      name: params.profileName,
      type: 'v2ray',
      protocol: 'vless',
      server: params.serverAddress,
      port: params.port,
      uuid: params.uuid,
      tls: true,
      sni: params.sni,
      transport: 'ws',
      wsPath: params.wsPath,
      wsHost: params.bugHost,
      mux: false,
      allowInsecure: true,
      remarks: `Telecom-VPN-${params.profileName}`,
    };
    return JSON.stringify(netmodObj, null, 2);
  }

  /**
   * 4. NPV Tunnel Configuration (.npvt) for Apple iOS (iPhone/iPad)
   */
  public static buildNpvtConfig(params: {
    uuid: string;
    serverAddress: string;
    port: number;
    wsPath: string;
    sni: string;
    bugHost: string;
    profileName: string;
  }): string {
    const npvtData = {
      version: 1,
      name: params.profileName,
      server: params.serverAddress,
      server_port: params.port,
      uuid: params.uuid,
      encryption: 'none',
      transport: 'ws',
      host: params.bugHost,
      path: params.wsPath,
      tls: true,
      sni: params.sni,
      allow_insecure: true,
    };
    // Encrypted / Base64 wrapped payload for NPV Tunnel
    return Buffer.from(JSON.stringify(npvtData)).toString('base64');
  }

  /**
   * 5. Clash Meta Configuration (YAML) for Windows, macOS, Linux, Android
   */
  public static buildClashYamlConfig(params: {
    uuid: string;
    serverAddress: string;
    port: number;
    wsPath: string;
    sni: string;
    bugHost: string;
    profileName: string;
  }): string {
    return [
      `port: 7890`,
      `socks-port: 7891`,
      `allow-lan: false`,
      `mode: rule`,
      `log-level: info`,
      `proxies:`,
      `  - name: "${params.profileName}"`,
      `    type: vless`,
      `    server: ${params.serverAddress}`,
      `    port: ${params.port}`,
      `    uuid: ${params.uuid}`,
      `    network: ws`,
      `    tls: true`,
      `    servername: ${params.sni}`,
      `    client-fingerprint: chrome`,
      `    alpn:`,
      `      - http/1.1`,
      `    skip-cert-verify: true`,
      `    ws-opts:`,
      `      path: "${params.wsPath}"`,
      `      headers:`,
      `        Host: ${params.bugHost}`,
      `proxy-groups:`,
      `  - name: PROXY`,
      `    type: select`,
      `    proxies:`,
      `      - "${params.profileName}"`,
      `rules:`,
      `  - MATCH,PROXY`,
    ].join('\n');
  }

  /**
   * 6. Native Linux / macOS Xray Client Configuration (config.json)
   */
  public static buildLinuxXrayConfig(params: {
    uuid: string;
    serverAddress: string;
    port: number;
    wsPath: string;
    sni: string;
    bugHost: string;
  }): string {
    const xrayClientObj = {
      log: { loglevel: 'warning' },
      inbounds: [
        {
          tag: 'socks-in',
          port: 10808,
          listen: '127.0.0.1',
          protocol: 'socks',
          settings: { auth: 'noauth', udp: true },
        },
        {
          tag: 'http-in',
          port: 10809,
          listen: '127.0.0.1',
          protocol: 'http',
          settings: { allowTransparent: false },
        },
      ],
      outbounds: [
        {
          tag: 'proxy',
          protocol: 'vless',
          settings: {
            vnext: [
              {
                address: params.serverAddress,
                port: params.port,
                users: [{ id: params.uuid, encryption: 'none', level: 0 }],
              },
            ],
          },
          streamSettings: {
            network: 'ws',
            security: 'tls',
            tlsSettings: { serverName: params.sni, allowInsecure: true },
            wsSettings: {
              path: params.wsPath,
              headers: { Host: params.bugHost },
            },
          },
        },
        { protocol: 'freedom', tag: 'direct' },
      ],
    };
    return JSON.stringify(xrayClientObj, null, 2);
  }

  /**
   * 7. HTTP Injector Payload (.ehi) for Android
   */
  public static buildHttpInjectorPayload(params: {
    serverAddress: string;
    port: number;
    wsPath: string;
    bugHost: string;
    sni: string;
  }): string {
    return [
      `# ==========================================`,
      `# HTTP Injector / SSL SNI Setup (Android)`,
      `# ==========================================`,
      `Tunnel Type: SSL / TLS (Direct / SNI)`,
      `Server: ${params.serverAddress}`,
      `Port: ${params.port}`,
      `Server Name Indication (SNI / Spoof Host): ${params.sni}`,
      ``,
      `[Payload for HTTP / WebSocket Proxy Mode]:`,
      `GET ${params.wsPath} HTTP/1.1[crlf]Host: ${params.bugHost}[crlf]Upgrade: websocket[crlf]Connection: Upgrade[crlf]Sec-WebSocket-Key: [random][crlf][crlf]`,
    ].join('\n');
  }

  /**
   * Syncs new client UUID to Edge Gateway Xray config
   */
  public static async syncClientToEdgeNode(node: VPNNode, uuid: string, email: string): Promise<boolean> {
    try {
      let max_devices = 3;
      try {
        const userRes = await db.query(
          `SELECT sp.max_devices 
           FROM users u 
           JOIN user_subscriptions us ON us.user_id = u.id AND us.status = 'ACTIVE'
           JOIN subscription_plans sp ON sp.id = us.plan_id
           WHERE u.email = $1`,
          [email]
        );
        if (userRes.rowCount && userRes.rowCount > 0) {
          max_devices = userRes.rows[0].max_devices;
        }
      } catch (dbErr) {
        console.warn(`[V2RayService] Failed to fetch max_devices for email ${email}`);
      }

      let baseEndpoint = node.daemon_api_endpoint;
      if (baseEndpoint.includes('localhost') || baseEndpoint.includes('127.0.0.1')) {
        baseEndpoint = baseEndpoint.replace(/localhost|127\.0\.0\.1/, '172.17.0.1');
      }
      const endpoint = `${baseEndpoint}/api/peers`;
      console.log(`[V2RayService] Syncing client UUID ${uuid} (${email}) to daemon: ${endpoint}`);
      const resp = await axios.post(
        endpoint,
        { protocol: 'V2RAY_VLESS', v2ray_uuid: uuid, email, max_devices },
        { headers: { 'X-Node-Secret': config.nodes.apiSecret }, timeout: 6000 }
      );
      console.log(`[V2RayService] Sync result from daemon:`, resp.status, resp.data);
      return true;
    } catch (err: any) {
      console.warn(`[V2RayService] Failed to notify edge node ${node.id}:`, err.message);
      return false;
    }
  }

  /**
   * Removes client UUID from Edge Gateway
   */
  public static async removeClientFromEdgeNode(node: VPNNode, uuid: string): Promise<boolean> {
    try {
      let baseEndpoint = node.daemon_api_endpoint;
      if (baseEndpoint.includes('localhost') || baseEndpoint.includes('127.0.0.1')) {
        baseEndpoint = baseEndpoint.replace(/localhost|127\.0\.0\.1/, '172.17.0.1');
      }
      const endpoint = `${baseEndpoint}/api/peers/${encodeURIComponent(uuid)}`;
      console.log(`[V2RayService] Removing client UUID ${uuid} from daemon: ${endpoint}`);
      const resp = await axios.delete(endpoint, {
        headers: { 'X-Node-Secret': config.nodes.apiSecret },
        timeout: 6000,
      });
      console.log(`[V2RayService] Remove result from daemon:`, resp.status, resp.data);
      return true;
    } catch (err: any) {
      console.warn(`[V2RayService] Failed to remove V2Ray client ${uuid} from node ${node.id}:`, err.message);
      return false;
    }
  }

  /**
   * Syncs all active V2Ray peers from database to their respective edge nodes
   */
  public static async syncAllActiveClientsToNodes(): Promise<void> {
    try {
      const peersRes = await db.query<{
        v2ray_uuid: string;
        user_email: string;
        node_id: string;
      }>(`
        SELECT p.v2ray_uuid, u.email as user_email, p.node_id
        FROM vpn_peers p
        JOIN users u ON u.id = p.user_id
        WHERE p.protocol = 'V2RAY_VLESS' AND p.status = 'ACTIVE' AND p.v2ray_uuid IS NOT NULL
      `);

      if (!peersRes.rows || peersRes.rows.length === 0) return;

      const nodesRes = await db.query<VPNNode>(`SELECT * FROM vpn_nodes WHERE status = 'ONLINE'`);
      const nodesMap = new Map<string, VPNNode>();
      for (const n of nodesRes.rows) {
        nodesMap.set(n.id, n);
      }

      for (const peer of peersRes.rows) {
        const node = nodesMap.get(peer.node_id) || nodesRes.rows[0];
        if (node) {
          await this.syncClientToEdgeNode(node, peer.v2ray_uuid, peer.user_email);
        }
      }
      console.log(`[V2RayService] Successfully synchronized ${peersRes.rows.length} active V2Ray peers to nodes.`);
    } catch (err: any) {
      console.warn('[V2RayService] Failed to sync all active clients on startup:', err.message);
    }
  }

  /**
   * Complete multi-platform provision flow
   */
  public static async provisionV2RayPeer(params: {
    userId: string;
    nodeId: string;
    deviceName: string;
    bugHost: string;
    sni?: string;
    wsPath?: string;
    serverAddress?: string;
    userEmail: string;
  }): Promise<V2RayClientConfig> {
    const { userId, nodeId, deviceName, bugHost, userEmail } = params;

    const nodeRes = await db.query<VPNNode>(`SELECT * FROM vpn_nodes WHERE id = $1`, [nodeId]);
    if (nodeRes.rowCount === 0) throw new Error(`VPN Node ${nodeId} not found`);
    const node = nodeRes.rows[0];

    const uuid = this.generateUuid();
    const isCustomDomain = params.serverAddress && params.serverAddress.trim() && !/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(params.serverAddress.trim());
    const serverAddress = (params.serverAddress && params.serverAddress.trim()) ? params.serverAddress.trim() : node.public_ip;
    const sni = params.sni || bugHost; // ISP Package SNI (e.g. zoom.us / v.whatsapp.net) for free data bypass
    const host = isCustomDomain ? serverAddress : (params.sni || bugHost); // HTTP Host header for Cloudflare origin routing
    const wsPath = params.wsPath || '/vpn-ws';
    const serverPort = node.v2ray_port || 443;
    const profileTag = `${deviceName}-${bugHost.replace(/[^a-z0-9]/gi, '_')}`;

    await db.query<VPNPeer>(
      `INSERT INTO vpn_peers (user_id, node_id, device_name, protocol, v2ray_uuid, bug_host, ws_path, tls_sni, server_address, status)
       VALUES ($1, $2, $3, 'V2RAY_VLESS', $4, $5, $6, $7, $8, 'ACTIVE')
       ON CONFLICT (user_id, device_name)
       DO UPDATE SET protocol = 'V2RAY_VLESS', v2ray_uuid = $4, bug_host = $5, ws_path = $6, tls_sni = $7, server_address = $8, status = 'ACTIVE', updated_at = NOW()`,
      [userId, nodeId, deviceName, uuid, bugHost, wsPath, sni, serverAddress]
    );

    const vlessUri = this.buildVlessUri({ uuid, serverAddress, port: serverPort, wsPath, sni, host, profileName: profileTag });
    const vmessUri = this.buildVmessUri({ uuid, serverAddress, port: serverPort, wsPath, sni, bugHost: host, profileName: profileTag });
    const netmodJson = this.buildNetmodConfig({ uuid, serverAddress, port: serverPort, wsPath, sni, bugHost: host, profileName: profileTag });
    const npvtConfig = this.buildNpvtConfig({ uuid, serverAddress, port: serverPort, wsPath, sni, bugHost: host, profileName: profileTag });
    const clashConfigYaml = this.buildClashYamlConfig({ uuid, serverAddress, port: serverPort, wsPath, sni, bugHost: host, profileName: profileTag });
    const linuxXrayConfigJson = this.buildLinuxXrayConfig({ uuid, serverAddress, port: serverPort, wsPath, sni, bugHost: host });
    const httpInjectorPayload = this.buildHttpInjectorPayload({ serverAddress, port: serverPort, wsPath, bugHost: host, sni });

    const qrCodeDataUrl = await QRCode.toDataURL(vlessUri);
    await this.syncClientToEdgeNode(node, uuid, userEmail);

    return {
      protocol: 'V2RAY_VLESS',
      uuid,
      serverAddress,
      port: serverPort,
      wsPath,
      sni,
      bugHost,
      vlessUri,
      vmessUri,
      netmodConfigJson: netmodJson,
      npvtConfig,
      clashConfigYaml,
      linuxXrayConfigJson,
      httpInjectorPayload,
      qrCodeDataUrl,
    };
  }
}
