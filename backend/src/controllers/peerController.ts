// ==============================================================================
// Multi-Protocol Peer & Device Controller (WireGuard & V2Ray / Netmod / HTTP Injector)
// ==============================================================================
import { Response } from 'express';
import { z } from 'zod';
import { db } from '../config/database';
import { WireGuardService } from '../services/wireguardService';
import { V2RayService } from '../services/v2rayService';
import { AuthRequest } from '../middleware/authMiddleware';
import { VPNNode, VPNPeer } from '../models/types';

const CreatePeerSchema = z.object({
  nodeId: z.string().uuid(),
  deviceName: z.string().min(1).max(50),
  protocol: z.enum(['WIREGUARD', 'V2RAY_VLESS', 'V2RAY_VMESS']).default('WIREGUARD'),
  bugHost: z.string().max(255).optional(), // e.g. 'v.whatsapp.net', 'web.facebook.com'
  sni: z.string().max(255).optional(),
  wsPath: z.string().max(100).default('/vpn-ws'),
});

export class PeerController {
  /**
   * List all registered devices (WireGuard & V2Ray) for user
   */
  public static async listPeers(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const peersRes = await db.query(
        `SELECT p.id, p.device_name, p.protocol, p.client_public_key, p.assigned_internal_ip, 
                p.v2ray_uuid, p.bug_host, p.ws_path, p.tls_sni, p.status, 
                p.last_handshake_at, p.created_at,
                n.id as node_id, n.name as node_name, n.provider, n.region, n.public_ip, 
                n.wireguard_port, n.v2ray_port
         FROM vpn_peers p
         JOIN vpn_nodes n ON n.id = p.node_id
         WHERE p.user_id = $1
         ORDER BY p.created_at DESC`,
        [userId]
      );

      res.json({ peers: peersRes.rows });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to retrieve devices', message: err.message });
    }
  }

  /**
   * Create new peer profile (WireGuard or V2Ray / Netmod / HTTP Injector)
   */
  public static async createPeer(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const userEmail = req.user!.email;
      const parsed = CreatePeerSchema.parse(req.body);

      // Check max device limit according to plan
      const subRes = await db.query(
        `SELECT sp.max_devices, COUNT(p.id) as current_devices
         FROM user_subscriptions us
         JOIN subscription_plans sp ON sp.id = us.plan_id
         LEFT JOIN vpn_peers p ON p.user_id = us.user_id AND p.status != 'REVOKED'
         WHERE us.user_id = $1 AND us.status = 'ACTIVE'
         GROUP BY sp.max_devices`,
        [userId]
      );

      if (subRes.rowCount && subRes.rowCount > 0) {
        const { max_devices, current_devices } = subRes.rows[0];
        if (parseInt(current_devices, 10) >= max_devices) {
          res.status(403).json({
            error: 'Device limit reached',
            message: `Your current plan allows a maximum of ${max_devices} devices.`,
          });
          return;
        }
      }

      if (parsed.protocol === 'WIREGUARD') {
        const clientConfig = await WireGuardService.provisionPeer(userId, parsed.nodeId, parsed.deviceName);
        res.status(201).json({
          message: 'WireGuard configuration generated successfully',
          protocol: 'WIREGUARD',
          deviceName: parsed.deviceName,
          config: clientConfig,
        });
      } else {
        // V2Ray / SNI Social Package Bypass
        const bugHost = parsed.bugHost || 'v.whatsapp.net';
        const v2rayConfig = await V2RayService.provisionV2RayPeer({
          userId,
          nodeId: parsed.nodeId,
          deviceName: parsed.deviceName,
          bugHost,
          sni: parsed.sni || bugHost,
          wsPath: parsed.wsPath,
          userEmail,
        });

        res.status(201).json({
          message: 'V2Ray / SNI Social Package configuration generated successfully',
          protocol: parsed.protocol,
          deviceName: parsed.deviceName,
          bugHost,
          config: v2rayConfig,
        });
      }
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: 'Validation error', details: err.errors });
        return;
      }
      res.status(500).json({ error: 'Failed to create configuration', message: err.message });
    }
  }

  /**
   * Download device configuration in .conf (WireGuard), .nm (Netmod), or .txt (Payload)
   */
  public static async downloadConfigFile(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const peerId = req.params.peerId;
      const format = (req.query.format as string) || 'auto';

      const peerRes = await db.query<VPNPeer & { node_public_ip: string; node_port: number; node_v2ray_port: number; node_pubkey: string }>(
        `SELECT p.*, n.public_ip AS node_public_ip, n.wireguard_port AS node_port, 
                n.v2ray_port AS node_v2ray_port, n.wireguard_public_key AS node_pubkey
         FROM vpn_peers p
         JOIN vpn_nodes n ON n.id = p.node_id
         WHERE p.id = $1 AND p.user_id = $2`,
        [peerId, userId]
      );

      if (peerRes.rowCount === 0) {
        res.status(404).json({ error: 'Device not found' });
        return;
      }

      const peer = peerRes.rows[0];

      if (peer.protocol === 'WIREGUARD' || format === 'conf') {
        const filename = `wg-${peer.device_name.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}.conf`;
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(`# WireGuard Profile: ${peer.device_name}\n# Address: ${peer.assigned_internal_ip}\n# Server Endpoint: ${peer.node_public_ip}:${peer.node_port}\n`);
      } else if (format === 'netmod' || format === 'nm') {
        // Windows PC & Android Netmod
        const filename = `netmod-${peer.device_name.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}.nm`;
        const netmodJson = V2RayService.buildNetmodConfig({
          uuid: peer.v2ray_uuid!,
          serverAddress: peer.node_public_ip,
          port: peer.node_v2ray_port || 443,
          wsPath: peer.ws_path || '/vpn-ws',
          sni: peer.tls_sni || peer.bug_host || 'v.whatsapp.net',
          bugHost: peer.bug_host || 'v.whatsapp.net',
          profileName: peer.device_name,
        });
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(netmodJson);
      } else if (format === 'npvt') {
        // Apple iOS NPV Tunnel
        const filename = `npv-${peer.device_name.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}.npvt`;
        const npvtData = V2RayService.buildNpvtConfig({
          uuid: peer.v2ray_uuid!,
          serverAddress: peer.node_public_ip,
          port: peer.node_v2ray_port || 443,
          wsPath: peer.ws_path || '/vpn-ws',
          sni: peer.tls_sni || peer.bug_host || 'v.whatsapp.net',
          bugHost: peer.bug_host || 'v.whatsapp.net',
          profileName: peer.device_name,
        });
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(npvtData);
      } else if (format === 'clash' || format === 'yaml') {
        // Windows, Mac, Linux, Android Clash Meta
        const filename = `clash-${peer.device_name.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}.yaml`;
        const clashYaml = V2RayService.buildClashYamlConfig({
          uuid: peer.v2ray_uuid!,
          serverAddress: peer.node_public_ip,
          port: peer.node_v2ray_port || 443,
          wsPath: peer.ws_path || '/vpn-ws',
          sni: peer.tls_sni || peer.bug_host || 'v.whatsapp.net',
          bugHost: peer.bug_host || 'v.whatsapp.net',
          profileName: peer.device_name,
        });
        res.setHeader('Content-Type', 'text/yaml');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(clashYaml);
      } else if (format === 'json' || format === 'xray') {
        // Linux & macOS native Xray client config
        const filename = `xray-config-${peer.device_name.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}.json`;
        const jsonConfig = V2RayService.buildLinuxXrayConfig({
          uuid: peer.v2ray_uuid!,
          serverAddress: peer.node_public_ip,
          port: peer.node_v2ray_port || 443,
          wsPath: peer.ws_path || '/vpn-ws',
          sni: peer.tls_sni || peer.bug_host || 'v.whatsapp.net',
          bugHost: peer.bug_host || 'v.whatsapp.net',
        });
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(jsonConfig);
      } else if (format === 'ehi' || format === 'payload') {
        // Android HTTP Injector Payload
        const payload = V2RayService.buildHttpInjectorPayload({
          serverAddress: peer.node_public_ip,
          port: peer.node_v2ray_port || 443,
          wsPath: peer.ws_path || '/vpn-ws',
          bugHost: peer.bug_host || 'v.whatsapp.net',
          sni: peer.tls_sni || peer.bug_host || 'v.whatsapp.net',
        });
        res.setHeader('Content-Type', 'text/plain');
        res.send(payload);
      } else {
        // Universal VLESS URI Link
        const vlessUri = V2RayService.buildVlessUri({
          uuid: peer.v2ray_uuid!,
          serverAddress: peer.node_public_ip,
          port: peer.node_v2ray_port || 443,
          wsPath: peer.ws_path || '/vpn-ws',
          sni: peer.tls_sni || peer.bug_host || 'v.whatsapp.net',
          profileName: peer.device_name,
        });
        res.setHeader('Content-Type', 'text/plain');
        res.send(vlessUri);
      }
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to download config', message: err.message });
    }
  }

  /**
   * Revoke & remove peer
   */
  public static async deletePeer(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const peerId = req.params.peerId;

      const peerRes = await db.query<VPNPeer & { node: VPNNode }>(
        `SELECT p.*, row_to_json(n.*) as node
         FROM vpn_peers p
         JOIN vpn_nodes n ON n.id = p.node_id
         WHERE p.id = $1 AND p.user_id = $2`,
        [peerId, userId]
      );

      if (peerRes.rowCount === 0) {
        res.status(404).json({ error: 'Device not found' });
        return;
      }

      const peer = peerRes.rows[0];

      // Remove from edge gateway
      if (peer.node) {
        if (peer.protocol === 'WIREGUARD' && peer.client_public_key) {
          await WireGuardService.removePeerFromEdgeNode(peer.node, peer.client_public_key);
        } else if (peer.v2ray_uuid) {
          await V2RayService.removeClientFromEdgeNode(peer.node, peer.v2ray_uuid);
        }
      }

      await db.query(`DELETE FROM vpn_peers WHERE id = $1`, [peerId]);
      res.json({ message: 'Device revoked and removed successfully' });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to delete device', message: err.message });
    }
  }
}
