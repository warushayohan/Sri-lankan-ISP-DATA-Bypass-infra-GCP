// ==============================================================================
// Admin Metrics & Direct Client Onboarding Controller
// ==============================================================================
import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { db } from '../config/database';
import { CostService } from '../services/costService';
import { WireGuardService } from '../services/wireguardService';
import { V2RayService } from '../services/v2rayService';
import { SubscriptionPlan, TunnelProtocol, User } from '../models/types';

const AdminOnboardSchema = z.object({
  email: z.string().email(),
  fullName: z.string().min(2),
  planCode: z.string().default('TIER_100GB'),
  nodeId: z.string().uuid(),
  deviceName: z.string().min(1).max(50),
  protocol: z.enum(['WIREGUARD', 'V2RAY_VLESS', 'V2RAY_VMESS']).default('V2RAY_VLESS'),
  bugHost: z.string().default('v.whatsapp.net'),
  sni: z.string().optional(),
});

export class MetricsController {
  /**
   * System-wide multi-cloud infrastructure and financial performance metrics
   */
  public static async getMetrics(req: Request, res: Response): Promise<void> {
    try {
      const metrics = await CostService.getSystemMetrics();
      res.json(metrics);
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to compute infrastructure metrics', message: err.message });
    }
  }

  /**
   * Admin-directed fast client onboarding (Creates user + subscription + instant config)
   */
  public static async adminOnboardClient(req: Request, res: Response): Promise<void> {
    try {
      const parsed = AdminOnboardSchema.parse(req.body);
      const { email, fullName, planCode, nodeId, deviceName, protocol, bugHost } = parsed;

      // 1. Verify Plan
      const planRes = await db.query<SubscriptionPlan>(
        'SELECT * FROM subscription_plans WHERE code = $1 AND is_active = TRUE',
        [planCode]
      );
      if (planRes.rowCount === 0) {
        res.status(400).json({ error: `Invalid plan code: ${planCode}` });
        return;
      }
      const plan = planRes.rows[0];

      // 2. Check or Create User
      let userId: string;
      const existing = await db.query<User>('SELECT id FROM users WHERE email = $1', [email]);
      if (existing.rowCount && existing.rowCount > 0) {
        userId = existing.rows[0].id;
      } else {
        const dummyPass = await bcrypt.hash(`Client@${Math.random().toString(36).slice(-8)}!`, 10);
        const userRes = await db.query<User>(
          `INSERT INTO users (email, password_hash, full_name, status)
           VALUES ($1, $2, $3, 'ACTIVE')
           RETURNING id`,
          [email, dummyPass, fullName]
        );
        userId = userRes.rows[0].id;

        // Initialize Subscription
        const now = new Date();
        const cycleEnd = new Date(now);
        cycleEnd.setDate(cycleEnd.getDate() + 30);
        const subRes = await db.query(
          `INSERT INTO user_subscriptions (user_id, plan_id, status, billing_cycle_start, billing_cycle_end)
           VALUES ($1, $2, 'ACTIVE', $3, $4)
           RETURNING id`,
          [userId, plan.id, now, cycleEnd]
        );

        await db.query(
          `INSERT INTO bandwidth_cycle_usage (user_id, subscription_id, cycle_start, cycle_end)
           VALUES ($1, $2, $3, $4)`,
          [userId, subRes.rows[0].id, now, cycleEnd]
        );
      }

      // 3. Generate Device Configuration
      let clientConfig: any;
      if (protocol === 'WIREGUARD') {
        clientConfig = await WireGuardService.provisionPeer(userId, nodeId, deviceName);
      } else {
        clientConfig = await V2RayService.provisionV2RayPeer({
          userId,
          nodeId,
          deviceName,
          bugHost: bugHost || 'v.whatsapp.net',
          sni: parsed.sni || bugHost,
          userEmail: email,
        });
      }

      res.status(201).json({
        message: 'Client onboarded successfully',
        client: {
          id: userId,
          email,
          fullName,
          plan: plan.name,
          dataCapBytes: plan.data_cap_bytes,
        },
        device: {
          deviceName,
          protocol,
          bugHost: protocol !== 'WIREGUARD' ? bugHost : 'Direct UDP',
        },
        config: clientConfig,
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: 'Validation error', details: err.errors });
        return;
      }
      res.status(500).json({ error: 'Failed to onboard client', message: err.message });
    }
  }

  /**
   * List all clients with their subscriptions, devices, and bandwidth usage
   */
  public static async listAllClients(req: Request, res: Response): Promise<void> {
    try {
      const clientsRes = await db.query(`
        SELECT 
          u.id as user_id,
          u.email,
          u.full_name,
          u.status as user_status,
          u.created_at,
          sp.name as plan_name,
          sp.code as plan_code,
          sp.data_cap_bytes,
          COALESCE(bw.total_bytes_used, 0) as total_bytes_used,
          COALESCE(bw.is_cap_exceeded, false) as is_cap_exceeded,
          json_agg(
            json_build_object(
              'peer_id', p.id,
              'device_name', p.device_name,
              'protocol', p.protocol,
              'status', p.status,
              'node_id', p.node_id,
              'node_name', n.name,
              'provider', n.provider,
              'bug_host', p.bug_host
            )
          ) FILTER (WHERE p.id IS NOT NULL) as devices
        FROM users u
        LEFT JOIN user_subscriptions us ON us.user_id = u.id AND us.status = 'ACTIVE'
        LEFT JOIN subscription_plans sp ON sp.id = us.plan_id
        LEFT JOIN bandwidth_cycle_usage bw ON bw.user_id = u.id
        LEFT JOIN vpn_peers p ON p.user_id = u.id AND p.status = 'ACTIVE'
        LEFT JOIN vpn_nodes n ON n.id = p.node_id
        GROUP BY u.id, u.email, u.full_name, u.status, u.created_at, sp.name, sp.code, sp.data_cap_bytes, bw.total_bytes_used, bw.is_cap_exceeded
        ORDER BY u.created_at DESC
      `);

      res.json({
        total: clientsRes.rowCount,
        clients: clientsRes.rows,
      });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to retrieve clients', message: err.message });
    }
  }

  /**
   * Get the full connection profile (VLESS URI, QR, all configs) for a specific peer/tunnel
   */
  public static async getClientTunnelProfile(req: Request, res: Response): Promise<void> {
    const { peerId } = req.params;
    if (!peerId || !/^[0-9a-f-]{36}$/.test(peerId)) {
      res.status(400).json({ error: 'Invalid peer ID' });
      return;
    }

    try {
      const peerRes = await db.query(`
        SELECT
          p.id as peer_id,
          p.device_name,
          p.protocol,
          p.v2ray_uuid,
          p.bug_host,
          p.ws_path,
          p.tls_sni,
          p.status,
          p.user_id,
          u.email,
          u.full_name,
          n.public_ip,
          n.v2ray_port,
          n.name as node_name,
          n.provider,
          COALESCE(sp.max_devices, 3) as max_devices
        FROM vpn_peers p
        JOIN users u ON u.id = p.user_id
        JOIN vpn_nodes n ON n.id = p.node_id
        LEFT JOIN user_subscriptions us ON us.user_id = u.id AND us.status = 'ACTIVE'
        LEFT JOIN subscription_plans sp ON sp.id = us.plan_id
        WHERE p.id = $1
      `, [peerId]);

      if (!peerRes.rowCount || peerRes.rowCount === 0) {
        res.status(404).json({ error: 'Tunnel not found' });
        return;
      }

      const peer = peerRes.rows[0];

      if (!peer.v2ray_uuid) {
        // WireGuard peer — return what we have
        res.json({
          peerId: peer.peer_id,
          deviceName: peer.device_name,
          protocol: peer.protocol,
          status: peer.status,
          email: peer.email,
          fullName: peer.full_name,
          serverAddress: peer.public_ip,
          nodeInfo: `${peer.provider} — ${peer.node_name}`,
          note: 'WireGuard config is stored on the gateway. Use the device config file downloaded at setup.',
        });
        return;
      }

      const { uuid, serverAddress, port, wsPath, sni, bugHost, profileName } = {
        uuid: peer.v2ray_uuid,
        serverAddress: peer.public_ip,
        port: peer.v2ray_port || 443,
        wsPath: peer.ws_path || '/vpn-ws',
        sni: peer.tls_sni || peer.bug_host,
        bugHost: peer.bug_host,
        profileName: `${peer.device_name}-${(peer.bug_host || '').replace(/[^a-z0-9]/gi, '_')}`,
      };

      const vlessUri = V2RayService.buildVlessUri({ uuid, serverAddress, port, wsPath, sni, profileName });
      const vmessUri = V2RayService.buildVmessUri({ uuid, serverAddress, port, wsPath, sni, bugHost, profileName });
      const netmodJson = V2RayService.buildNetmodConfig({ uuid, serverAddress, port, wsPath, sni, bugHost, profileName });
      const npvtConfig = V2RayService.buildNpvtConfig({ uuid, serverAddress, port, wsPath, sni, bugHost, profileName });
      const clashYaml = V2RayService.buildClashYamlConfig({ uuid, serverAddress, port, wsPath, sni, bugHost, profileName });
      const linuxJson = V2RayService.buildLinuxXrayConfig({ uuid, serverAddress, port, wsPath, sni, bugHost });
      const httpPayload = V2RayService.buildHttpInjectorPayload({ serverAddress, port, wsPath, bugHost, sni });

      const QRCode = require('qrcode');
      const qrCodeDataUrl = await QRCode.toDataURL(vlessUri);

      res.json({
        peerId: peer.peer_id,
        deviceName: peer.device_name,
        protocol: peer.protocol,
        status: peer.status,
        email: peer.email,
        fullName: peer.full_name,
        serverAddress,
        port,
        nodeInfo: `${peer.provider} — ${peer.node_name}`,
        bugHost,
        uuid,
        maxDevices: peer.max_devices,
        vlessUri,
        vmessUri,
        netmodConfigJson: netmodJson,
        npvtConfig,
        clashConfigYaml: clashYaml,
        linuxXrayConfigJson: linuxJson,
        httpInjectorPayload: httpPayload,
        qrCodeDataUrl,
      });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to build client profile', message: err.message });
    }
  }

  /**
   * Add an additional tunnel/device to an existing client by userId
   */
  public static async addTunnelToClient(req: Request, res: Response): Promise<void> {
    const AddTunnelSchema = z.object({
      userId: z.string().uuid('Invalid user ID'),
      nodeId: z.string().uuid('Invalid node ID'),
      deviceName: z.string().min(1, 'Device name required').max(50, 'Device name too long'),
      protocol: z.enum(['WIREGUARD', 'V2RAY_VLESS', 'V2RAY_VMESS']).default('V2RAY_VLESS'),
      bugHost: z.string().min(1, 'Bug host required').default('v.whatsapp.net'),
      sni: z.string().optional(),
    });

    try {
      const parsed = AddTunnelSchema.parse(req.body);
      const { userId, nodeId, deviceName, protocol, bugHost } = parsed;

      // Verify user exists
      const userRes = await db.query<User>('SELECT * FROM users WHERE id = $1', [userId]);
      if (!userRes.rowCount || userRes.rowCount === 0) {
        res.status(404).json({ error: 'User not found', field: 'userId' });
        return;
      }
      const user = userRes.rows[0];

      // Check device name uniqueness for this user
      const existingDevice = await db.query(
        'SELECT id FROM vpn_peers WHERE user_id = $1 AND device_name = $2 AND status != \'REVOKED\'',
        [userId, deviceName]
      );
      if (existingDevice.rowCount && existingDevice.rowCount > 0) {
        res.status(409).json({ error: `Device name "${deviceName}" already exists for this client. Choose a different name.`, field: 'deviceName' });
        return;
      }

      let clientConfig: any;
      if (protocol === 'WIREGUARD') {
        clientConfig = await WireGuardService.provisionPeer(userId, nodeId, deviceName);
      } else {
        clientConfig = await V2RayService.provisionV2RayPeer({
          userId, nodeId, deviceName,
          bugHost: bugHost || 'v.whatsapp.net',
          sni: parsed.sni || bugHost,
          userEmail: user.email,
        });
      }

      res.status(201).json({
        message: 'Tunnel added successfully',
        device: { deviceName, protocol, bugHost: protocol !== 'WIREGUARD' ? bugHost : 'Direct UDP' },
        config: clientConfig,
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: 'Validation error', details: err.errors.map(e => ({ field: e.path.join('.'), message: e.message })) });
        return;
      }
      res.status(500).json({ error: 'Failed to add tunnel', message: err.message });
    }
  }

  /**
   * Edit a client's subscription plan (upgrade / downgrade)
   */
  public static async editClientSubscription(req: Request, res: Response): Promise<void> {
    const EditSubSchema = z.object({
      userId: z.string().uuid('Invalid user ID'),
      newPlanCode: z.string().min(1, 'Plan code required'),
    });

    try {
      const parsed = EditSubSchema.parse(req.body);
      const { userId, newPlanCode } = parsed;

      // Verify user
      const userRes = await db.query('SELECT id, email FROM users WHERE id = $1', [userId]);
      if (!userRes.rowCount || userRes.rowCount === 0) {
        res.status(404).json({ error: 'User not found', field: 'userId' });
        return;
      }

      // Verify new plan exists
      const planRes = await db.query<SubscriptionPlan>(
        'SELECT * FROM subscription_plans WHERE code = $1 AND is_active = TRUE',
        [newPlanCode]
      );
      if (!planRes.rowCount || planRes.rowCount === 0) {
        res.status(400).json({ error: `Plan "${newPlanCode}" not found or inactive`, field: 'newPlanCode' });
        return;
      }
      const newPlan = planRes.rows[0];

      // Update active subscription
      const subRes = await db.query(
        `UPDATE user_subscriptions
         SET plan_id = $1, updated_at = NOW()
         WHERE user_id = $2 AND status = 'ACTIVE'
         RETURNING id`,
        [newPlan.id, userId]
      );

      if (!subRes.rowCount || subRes.rowCount === 0) {
        // Create new subscription if none exists
        const now = new Date();
        const cycleEnd = new Date(now);
        cycleEnd.setDate(cycleEnd.getDate() + 30);
        await db.query(
          `INSERT INTO user_subscriptions (user_id, plan_id, status, billing_cycle_start, billing_cycle_end)
           VALUES ($1, $2, 'ACTIVE', $3, $4)`,
          [userId, newPlan.id, now, cycleEnd]
        );
      }

      // Reset bandwidth cap exceeded flag if upgrading
      await db.query(
        `UPDATE bandwidth_cycle_usage SET is_cap_exceeded = FALSE WHERE user_id = $1`,
        [userId]
      );

      // Reactivate user if suspended for quota
      await db.query(
        `UPDATE users SET status = 'ACTIVE', updated_at = NOW() WHERE id = $1 AND status = 'QUOTA_EXCEEDED'`,
        [userId]
      );

      res.json({
        message: `Subscription updated to ${newPlan.name} (${newPlan.currency} ${newPlan.price_cents / 100})`,
        plan: { code: newPlan.code, name: newPlan.name, price_cents: newPlan.price_cents, currency: newPlan.currency, data_cap_bytes: newPlan.data_cap_bytes },
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: 'Validation error', details: err.errors.map(e => ({ field: e.path.join('.'), message: e.message })) });
        return;
      }
      res.status(500).json({ error: 'Failed to update subscription', message: err.message });
    }
  }

  /**
   * Permanently delete a specific tunnel (peer) by peerId
   */
  public static async deleteTunnel(req: Request, res: Response): Promise<void> {
    const { peerId } = req.params;
    if (!peerId || !/^[0-9a-f-]{36}$/.test(peerId)) {
      res.status(400).json({ error: 'Invalid peer ID format', field: 'peerId' });
      return;
    }

    try {
      const peerRes = await db.query(
       `DELETE FROM vpn_peers WHERE id = $1 RETURNING id, device_name, v2ray_uuid, node_id`,
        [peerId]
      );
      if (!peerRes.rowCount || peerRes.rowCount === 0) {
        res.status(404).json({ error: 'Tunnel not found', field: 'peerId' });
        return;
      }

      const peer = peerRes.rows[0];

      // Best-effort remove from Xray edge daemon
      if (peer.v2ray_uuid) {
        try {
          const nodeRes = await db.query('SELECT * FROM vpn_nodes WHERE id = $1', [peer.node_id]);
          if (nodeRes.rowCount && nodeRes.rowCount > 0) {
            await V2RayService.removeClientFromEdgeNode(nodeRes.rows[0], peer.v2ray_uuid);
          }
        } catch (_) {}
      }

     res.json({ message: `Tunnel "${peer.device_name}" deleted successfully`, peerId: peer.id });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to delete tunnel', message: err.message });
    }
  }
}
