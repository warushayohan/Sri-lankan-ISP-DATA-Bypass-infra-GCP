// ==============================================================================
// Admin Metrics & Direct Client Onboarding Controller
// ==============================================================================
import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { db } from '../config/database';
import { redis, RedisKeys } from '../config/redis';
import { CostService } from '../services/costService';
import { WireGuardService } from '../services/wireguardService';
import { V2RayService } from '../services/v2rayService';
import { QuotaEnforcerService } from '../services/quotaEnforcerService';
import { SubscriptionPlan, TunnelProtocol, User, VPNPeer } from '../models/types';

const AdminOnboardSchema = z.object({
  email: z.string().email(),
  fullName: z.string().min(2),
  planCode: z.string().default('TIER_100GB'),
  nodeId: z.string().uuid(),
  deviceName: z.string().min(1).max(50),
  protocol: z.enum(['WIREGUARD', 'V2RAY_VLESS', 'V2RAY_VMESS']).default('V2RAY_VLESS'),
  bugHost: z.string().default('v.whatsapp.net'),
  sni: z.string().optional(),
  serverAddress: z.string().optional().nullable(),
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
      let finalDeviceName = deviceName;
      const existing = await db.query<User>('SELECT id, full_name, email FROM users WHERE email = $1', [email]);
      if (existing.rowCount && existing.rowCount > 0) {
        userId = existing.rows[0].id;

        // Unblock user if they were previously suspended/blocked
        await db.query(`UPDATE users SET status = 'ACTIVE', updated_at = NOW() WHERE id = $1`, [userId]);
        await redis.del(RedisKeys.userQuotaLocked(userId));

        // Get user's active plan
        const userSubRes = await db.query(`
          SELECT sp.* 
          FROM user_subscriptions us
          JOIN subscription_plans sp ON sp.id = us.plan_id
          WHERE us.user_id = $1 AND us.status = 'ACTIVE'
          LIMIT 1
        `, [userId]);
        const effectivePlan = userSubRes.rows[0] || plan;

        const devCountRes = await db.query(`SELECT COUNT(id) as count FROM vpn_peers WHERE user_id = $1 AND status != 'REVOKED'`, [userId]);
        const currentDevs = parseInt(devCountRes.rows[0]?.count || '0', 10);
        if (currentDevs >= (effectivePlan.max_devices || 1)) {
          res.status(403).json({ 
            error: `Max devices limit reached (${currentDevs}/${effectivePlan.max_devices}) for registered client "${email}". Upgrade package in Clients Roster to add more devices.`,
            field: 'email'
          });
          return;
        }

        // If this device name already exists for the user, make it unique
        const devExists = await db.query('SELECT id FROM vpn_peers WHERE user_id = $1 AND device_name = $2', [userId, deviceName]);
        if (devExists.rowCount && devExists.rowCount > 0) {
          finalDeviceName = `${deviceName}-${currentDevs + 1}`;
        }

        // If user didn't have an active subscription, assign one
        if (!userSubRes.rowCount || userSubRes.rowCount === 0) {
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
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (user_id, cycle_start, cycle_end) DO NOTHING`,
            [userId, subRes.rows[0].id, now, cycleEnd]
          );
        }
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
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id, cycle_start, cycle_end) DO NOTHING`,
          [userId, subRes.rows[0].id, now, cycleEnd]
        );
      }

      // 3. Generate Device Configuration
      let clientConfig: any;
      if (protocol === 'WIREGUARD') {
        clientConfig = await WireGuardService.provisionPeer(userId, nodeId, finalDeviceName);
      } else {
        clientConfig = await V2RayService.provisionV2RayPeer({
          userId,
          nodeId,
          deviceName: finalDeviceName,
          bugHost: bugHost || 'v.whatsapp.net',
          sni: parsed.sni || bugHost,
          serverAddress: parsed.serverAddress || undefined,
          userEmail: email,
        });
      }

      res.status(201).json({
        message: existing.rowCount && existing.rowCount > 0
          ? `Device "${finalDeviceName}" added to existing client "${email}"`
          : 'Client onboarded successfully',
        client: {
          id: userId,
          email,
          fullName: existing.rows[0]?.full_name || fullName,
          plan: plan.name,
          dataCapBytes: plan.data_cap_bytes,
        },
        device: {
          deviceName: finalDeviceName,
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
          u.id,
          u.id as user_id,
          u.email,
          u.full_name,
          u.status as user_status,
          u.created_at,
          us.billing_cycle_start,
          us.billing_cycle_end,
          us.status as subscription_status,
          sp.name as plan_name,
          sp.code as plan_code,
          sp.data_cap_bytes,
          sp.max_devices,
          sp.max_speed_mbps,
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
        LEFT JOIN user_subscriptions us ON us.user_id = u.id AND us.status IN ('ACTIVE', 'EXPIRED')
        LEFT JOIN subscription_plans sp ON sp.id = us.plan_id
        LEFT JOIN bandwidth_cycle_usage bw ON bw.user_id = u.id
        LEFT JOIN vpn_peers p ON p.user_id = u.id AND p.status != 'REVOKED'
        LEFT JOIN vpn_nodes n ON n.id = p.node_id
        GROUP BY u.id, u.email, u.full_name, u.status, u.created_at, us.billing_cycle_start, us.billing_cycle_end, us.status, sp.name, sp.code, sp.data_cap_bytes, sp.max_devices, sp.max_speed_mbps, bw.total_bytes_used, bw.is_cap_exceeded
        ORDER BY u.created_at DESC
      `);

      const clients = await Promise.all(clientsRes.rows.map(async (client) => {
        const userCycleKey = RedisKeys.userCycleUsage(client.id);
        const cached = await redis.hgetall(userCycleKey);
        let liveBytes = Number(client.total_bytes_used || 0);
        if (cached && cached.total_bytes) {
          liveBytes = Math.max(liveBytes, parseInt(cached.total_bytes, 10));
        }
        return {
          ...client,
          total_bytes_used: liveBytes,
        };
      }));

      res.json({
        total: clients.length,
        clients: clients,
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
          p.server_address,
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
      const serverAddress = (peer.server_address && peer.server_address.trim()) ? peer.server_address.trim() : peer.public_ip;

      if (!peer.v2ray_uuid) {
        // WireGuard peer — return what we have
        res.json({
          peerId: peer.peer_id,
          deviceName: peer.device_name,
          protocol: peer.protocol,
          status: peer.status,
          email: peer.email,
          fullName: peer.full_name,
          serverAddress,
          nodeInfo: `${peer.provider} — ${peer.node_name}`,
          note: 'WireGuard config is stored on the gateway. Use the device config file downloaded at setup.',
        });
        return;
      }

      const isCustomDomain = serverAddress && !/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(serverAddress);
      const sni = peer.tls_sni || peer.bug_host; // ISP Free Bug Host (e.g. zoom.us)
      const host = isCustomDomain ? serverAddress : (peer.tls_sni || peer.bug_host); // Cloudflare Domain Host header

      const { uuid, port, wsPath, bugHost, profileName } = {
        uuid: peer.v2ray_uuid,
        port: peer.v2ray_port || 443,
        wsPath: peer.ws_path || '/vpn-ws',
        bugHost: host,
        profileName: `${peer.device_name}-${(peer.bug_host || '').replace(/[^a-z0-9]/gi, '_')}`,
      };

      const vlessUri = V2RayService.buildVlessUri({ uuid, serverAddress, port, wsPath, sni, host, profileName });
      const vmessUri = V2RayService.buildVmessUri({ uuid, serverAddress, port, wsPath, sni, bugHost: host, profileName });
      const netmodJson = V2RayService.buildNetmodConfig({ uuid, serverAddress, port, wsPath, sni, bugHost: host, profileName });
      const npvtConfig = V2RayService.buildNpvtConfig({ uuid, serverAddress, port, wsPath, sni, bugHost: host, profileName });
      const clashYaml = V2RayService.buildClashYamlConfig({ uuid, serverAddress, port, wsPath, sni, bugHost: host, profileName });
      const linuxJson = V2RayService.buildLinuxXrayConfig({ uuid, serverAddress, port, wsPath, sni, bugHost: host });
      const httpPayload = V2RayService.buildHttpInjectorPayload({ serverAddress, port, wsPath, bugHost: host, sni });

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
      serverAddress: z.string().optional().nullable(),
    });

    try {
      const parsed = AddTunnelSchema.parse(req.body);
      const { userId, nodeId, deviceName, protocol, bugHost, serverAddress } = parsed;

      // Verify user exists
      const userRes = await db.query<User>('SELECT * FROM users WHERE id = $1', [userId]);
      if (!userRes.rowCount || userRes.rowCount === 0) {
        res.status(404).json({ error: 'User not found', field: 'userId' });
        return;
      }
      const user = userRes.rows[0];

      // Check Max Devices allowed by user's plan
      const userPlanRes = await db.query(`
        SELECT sp.max_devices, sp.name as plan_name 
        FROM user_subscriptions us
        JOIN subscription_plans sp ON sp.id = us.plan_id
        WHERE us.user_id = $1 AND us.status = 'ACTIVE'
        LIMIT 1
      `, [userId]);
      const maxDevices = userPlanRes.rows[0]?.max_devices || 1;
      const planName = userPlanRes.rows[0]?.plan_name || 'Current';

      const currentDevicesRes = await db.query(
        `SELECT COUNT(id) as count FROM vpn_peers WHERE user_id = $1 AND status != 'REVOKED'`,
        [userId]
      );
      const currentCount = parseInt(currentDevicesRes.rows[0]?.count || '0', 10);
      if (currentCount >= maxDevices) {
        res.status(403).json({
          error: `Device limit reached (${currentCount}/${maxDevices}) for ${planName} plan. Upgrade package to add more devices.`,
          field: 'deviceName'
        });
        return;
      }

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
          serverAddress: serverAddress || undefined,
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
        `DELETE FROM vpn_peers WHERE id = $1 RETURNING id, user_id, device_name, v2ray_uuid, client_public_key, node_id`,
        [peerId]
      );
      if (!peerRes.rowCount || peerRes.rowCount === 0) {
        res.status(404).json({ error: 'Tunnel not found', field: 'peerId' });
        return;
      }

      const peer = peerRes.rows[0];

      // Remove from edge daemon & Redis
      if (peer.v2ray_uuid) {
        try {
          const nodeRes = await db.query('SELECT * FROM vpn_nodes WHERE id = $1', [peer.node_id]);
          if (nodeRes.rowCount && nodeRes.rowCount > 0) {
            await V2RayService.removeClientFromEdgeNode(nodeRes.rows[0], peer.v2ray_uuid);
          }
          await redis.del(RedisKeys.peerMapping(peer.v2ray_uuid));
        } catch (_) {}
      } else if (peer.client_public_key) {
        try {
          const nodeRes = await db.query('SELECT * FROM vpn_nodes WHERE id = $1', [peer.node_id]);
          if (nodeRes.rowCount && nodeRes.rowCount > 0) {
            await WireGuardService.removePeerFromEdgeNode(nodeRes.rows[0], peer.client_public_key);
          }
          await redis.del(RedisKeys.peerMapping(peer.client_public_key));
        } catch (_) {}
      }

      // Check if user has any remaining peers
      const remainingRes = await db.query('SELECT COUNT(id) as cnt FROM vpn_peers WHERE user_id = $1', [peer.user_id]);
      const remainingPeers = parseInt(remainingRes.rows[0]?.cnt || '0', 10);
      
      // If no peers left for this user, clean up user account completely
      if (remainingPeers === 0) {
        await redis.del(RedisKeys.userCycleUsage(peer.user_id));
        await redis.del(RedisKeys.userQuotaLocked(peer.user_id));
        await redis.del(RedisKeys.userActivePlan(peer.user_id));
        await db.query('DELETE FROM users WHERE id = $1', [peer.user_id]);
      }

      res.json({ message: `Tunnel "${peer.device_name}" deleted successfully`, peerId: peer.id });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to delete tunnel', message: err.message });
    }
  }

  /**
   * Completely delete a client (user account, all tunnels, subscriptions, and bandwidth data)
   */
  public static async deleteClient(req: Request, res: Response): Promise<void> {
    const { userId } = req.params;
    if (!userId || !/^[0-9a-f-]{36}$/.test(userId)) {
      res.status(400).json({ error: 'Invalid user ID format', field: 'userId' });
      return;
    }

    try {
      const userRes = await db.query<User>('SELECT * FROM users WHERE id = $1', [userId]);
      if (!userRes.rowCount || userRes.rowCount === 0) {
        res.status(404).json({ error: 'Client not found', field: 'userId' });
        return;
      }
      const user = userRes.rows[0];

      // 1. Teardown all active sessions on edge nodes
      const peersRes = await db.query<VPNPeer>('SELECT * FROM vpn_peers WHERE user_id = $1', [userId]);
      for (const peer of peersRes.rows) {
        const nodeRes = await db.query('SELECT * FROM vpn_nodes WHERE id = $1', [peer.node_id]);
        if (nodeRes.rowCount && nodeRes.rowCount > 0) {
          const node = nodeRes.rows[0];
          if (peer.v2ray_uuid) {
            await V2RayService.removeClientFromEdgeNode(node, peer.v2ray_uuid);
            await redis.del(RedisKeys.peerMapping(peer.v2ray_uuid));
          }
          if (peer.client_public_key) {
            await WireGuardService.removePeerFromEdgeNode(node, peer.client_public_key);
            await redis.del(RedisKeys.peerMapping(peer.client_public_key));
          }
        }
      }

      // 2. Clear Redis cache keys
      await redis.del(RedisKeys.userCycleUsage(userId));
      await redis.del(RedisKeys.userQuotaLocked(userId));
      await redis.del(RedisKeys.userActivePlan(userId));

      // 3. Delete user from database (cascades to user_subscriptions, bandwidth_cycle_usage, vpn_peers)
      await db.query('DELETE FROM users WHERE id = $1', [userId]);

      res.json({ message: `Client "${user.full_name}" <${user.email}> deleted completely`, userId });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to delete client', message: err.message });
    }
  }

  /**
   * Block / Unblock (Suspend / Activate) a client
   */
  public static async toggleClientStatus(req: Request, res: Response): Promise<void> {
    const { userId } = req.params;
    try {
      const userRes = await db.query<User>('SELECT * FROM users WHERE id = $1', [userId]);
      if (!userRes.rowCount || userRes.rowCount === 0) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      const user = userRes.rows[0];

      if (user.status === 'ACTIVE') {
        // Block user: revoke all active sessions on edge nodes and mark BLOCKED
        await QuotaEnforcerService.lockUserForQuotaExceeded(userId);
        await db.query(`UPDATE users SET status = 'BLOCKED', updated_at = NOW() WHERE id = $1`, [userId]);
        res.json({ message: `Client ${user.full_name} (${user.email}) has been BLOCKED`, status: 'BLOCKED' });
      } else {
        // Unblock user: restore tunnels and mark ACTIVE
        await QuotaEnforcerService.unlockUser(userId);
        res.json({ message: `Client ${user.full_name} (${user.email}) has been ACTIVATED`, status: 'ACTIVE' });
      }
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to update client status', message: err.message });
    }
  }
}
