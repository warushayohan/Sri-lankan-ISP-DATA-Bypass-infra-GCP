// ==============================================================================
// WireGuard Management Service (Key Generation, IP Allocation, Config Building)
// ==============================================================================
import crypto from 'crypto';
import axios from 'axios';
import QRCode from 'qrcode';
import { db } from '../config/database';
import { vaultService } from '../config/vault';
import { config } from '../config/index';
import { VPNNode, VPNPeer, WireGuardClientConfig } from '../models/types';

export class WireGuardService {
  /**
   * Generates a WireGuard-compatible Curve25519 key pair in Base64
   */
  public static generateKeyPair(): { privateKey: string; publicKey: string } {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('x25519', {
      publicKeyEncoding: { format: 'der', type: 'spki' },
      privateKeyEncoding: { format: 'der', type: 'pkcs8' },
    });

    // WireGuard raw 32-byte key is at offset in DER format
    const privRaw = privateKey.subarray(privateKey.length - 32);
    const pubRaw = publicKey.subarray(publicKey.length - 32);

    return {
      privateKey: privRaw.toString('base64'),
      publicKey: pubRaw.toString('base64'),
    };
  }

  /**
   * Generates a 32-byte Preshared Key (PSK) for post-quantum / layered security
   */
  public static generatePresharedKey(): string {
    return crypto.randomBytes(32).toString('base64');
  }

  /**
   * Allocates the next available private IP from the node's internal subnet
   * e.g., for node with subnet '10.8.1.0/24', allocates 10.8.1.2, 10.8.1.3, etc.
   */
  public static async allocateInternalIp(nodeId: string, subnetCidr: string): Promise<string> {
    const [baseSubnet] = subnetCidr.split('/');
    const subnetParts = baseSubnet.split('.').map(Number);
    const basePrefix = `${subnetParts[0]}.${subnetParts[1]}.${subnetParts[2]}`;

    // Query currently assigned IPs on this node
    const res = await db.query(
      `SELECT assigned_internal_ip FROM vpn_peers WHERE node_id = $1`,
      [nodeId]
    );
    const assignedSet = new Set(
      res.rows.map((r: { assigned_internal_ip: string }) => r.assigned_internal_ip.replace('/32', ''))
    );

    // Reserved: .1 is the gateway server
    for (let host = 2; host <= 254; host++) {
      const candidateIp = `${basePrefix}.${host}`;
      if (!assignedSet.has(candidateIp)) {
        return `${candidateIp}/32`;
      }
    }

    throw new Error(`Subnet pool exhausted for node ${nodeId} (${subnetCidr})`);
  }

  /**
   * Builds the client WireGuard .conf file string
   */
  public static buildClientConfigFile(params: {
    clientPrivateKey: string;
    assignedIp: string;
    dnsServers: string[];
    serverPublicKey: string;
    presharedKey?: string;
    serverEndpoint: string;
    allowedIps?: string[];
  }): string {
    const dnsStr = (params.dnsServers.length > 0 ? params.dnsServers : config.nodes.defaultDns).join(', ');
    const allowedIpsStr = (params.allowedIps && params.allowedIps.length > 0)
      ? params.allowedIps.join(', ')
      : '0.0.0.0/0, ::/0'; // Default full-tunnel routing

    let conf = `[Interface]\n`;
    conf += `PrivateKey = ${params.clientPrivateKey}\n`;
    conf += `Address = ${params.assignedIp}\n`;
    conf += `DNS = ${dnsStr}\n\n`;

    conf += `[Peer]\n`;
    conf += `PublicKey = ${params.serverPublicKey}\n`;
    if (params.presharedKey) {
      conf += `PresharedKey = ${params.presharedKey}\n`;
    }
    conf += `Endpoint = ${params.serverEndpoint}\n`;
    conf += `AllowedIPs = ${allowedIpsStr}\n`;
    conf += `PersistentKeepalive = 25\n`;

    return conf;
  }

  /**
   * Registers or updates a peer on an edge node via the node's daemon API
   */
  public static async syncPeerToEdgeNode(
    node: VPNNode,
    peer: {
      publicKey: string;
      allowedIp: string;
      presharedKey?: string;
    }
  ): Promise<boolean> {
    try {
      const endpoint = `${node.daemon_api_endpoint}/api/peers`;
      await axios.post(
        endpoint,
        {
          public_key: peer.publicKey,
          allowed_ip: peer.allowedIp,
          preshared_key: peer.presharedKey || null,
        },
        {
          headers: { 'X-Node-Secret': config.nodes.apiSecret },
          timeout: 4000,
        }
      );
      return true;
    } catch (err: any) {
      console.warn(`[WireGuardService] Failed to notify edge node ${node.id} (${node.name}):`, err.message);
      // Return false but do not necessarily abort DB transaction if edge node will pull via sync
      return false;
    }
  }

  /**
   * Removes or blocks a peer on the edge node (e.g. Quota Exceeded or Revoked)
   */
  public static async removePeerFromEdgeNode(node: VPNNode, clientPublicKey: string): Promise<boolean> {
    try {
      const endpoint = `${node.daemon_api_endpoint}/api/peers/${encodeURIComponent(clientPublicKey)}`;
      await axios.delete(endpoint, {
        headers: { 'X-Node-Secret': config.nodes.apiSecret },
        timeout: 4000,
      });
      return true;
    } catch (err: any) {
      console.warn(`[WireGuardService] Failed to remove peer ${clientPublicKey} from node ${node.id}:`, err.message);
      return false;
    }
  }

  /**
   * Complete provision flow for a user device
   */
  public static async provisionPeer(
    userId: string,
    nodeId: string,
    deviceName: string
  ): Promise<WireGuardClientConfig> {
    // 1. Fetch Node
    const nodeRes = await db.query<VPNNode>(`SELECT * FROM vpn_nodes WHERE id = $1`, [nodeId]);
    if (nodeRes.rowCount === 0) {
      throw new Error(`VPN Node with ID ${nodeId} not found`);
    }
    const node = nodeRes.rows[0];

    // 2. Generate Keys
    const keyPair = this.generateKeyPair();
    const psk = this.generatePresharedKey();

    // 3. Allocate Internal IP
    const assignedIp = await this.allocateInternalIp(node.id, node.internal_subnet);

    // 4. Create Peer DB Record
    const insertRes = await db.query<VPNPeer>(
      `INSERT INTO vpn_peers (user_id, node_id, device_name, client_public_key, assigned_internal_ip, status)
       VALUES ($1, $2, $3, $4, $5, 'ACTIVE')
       ON CONFLICT (user_id, device_name) 
       DO UPDATE SET client_public_key = $4, assigned_internal_ip = $5, status = 'ACTIVE', updated_at = NOW()
       RETURNING *`,
      [userId, nodeId, deviceName, keyPair.publicKey, assignedIp]
    );
    const peer = insertRes.rows[0];

    // 5. Store Private Keys in HashiCorp Vault
    const vaultRef = await vaultService.storePeerKey(peer.id, keyPair.privateKey, psk);
    await db.query(`UPDATE vpn_peers SET preshared_key_vault_ref = $1 WHERE id = $2`, [vaultRef, peer.id]);

    // 6. Build Client Configuration File
    const serverEndpoint = `${node.public_ip}:${node.wireguard_port}`;
    const rawConfigFile = this.buildClientConfigFile({
      clientPrivateKey: keyPair.privateKey,
      assignedIp: assignedIp,
      dnsServers: node.dns_servers || config.nodes.defaultDns,
      serverPublicKey: node.wireguard_public_key,
      presharedKey: psk,
      serverEndpoint: serverEndpoint,
    });

    // 7. Generate QR Code Data URL for Mobile Clients
    const qrCodeDataUrl = await QRCode.toDataURL(rawConfigFile);

    // 8. Notify Edge Node
    await this.syncPeerToEdgeNode(node, {
      publicKey: keyPair.publicKey,
      allowedIp: assignedIp,
      presharedKey: psk,
    });

    return {
      protocol: 'WIREGUARD',
      privateKey: keyPair.privateKey,
      publicKey: keyPair.publicKey,
      presharedKey: psk,
      assignedIp: assignedIp,
      dns: node.dns_servers || config.nodes.defaultDns,
      serverEndpoint: serverEndpoint,
      serverPublicKey: node.wireguard_public_key,
      allowedIps: ['0.0.0.0/0', '::/0'],
      rawConfigFile: rawConfigFile,
      qrCodeDataUrl: qrCodeDataUrl,
    };
  }
}
