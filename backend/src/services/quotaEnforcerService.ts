// ==============================================================================
// Quota & Data Cap Enforcement Engine (100GB, 200GB, Unlimited Tiers)
// Enforces limits across WireGuard & V2Ray/SNI Social Package clients
// ==============================================================================
import { db } from '../config/database';
import { redis, RedisKeys } from '../config/redis';
import { WireGuardService } from './wireguardService';
import { V2RayService } from './v2rayService';
import { WebSocketService } from './websocketService';
import { config } from '../config/index';
import { VPNNode, VPNPeer } from '../models/types';

export class QuotaEnforcerService {
  /**
   * Enforce quota limits for a specific user
   */
  public static async enforceUserCap(userId: string, currentTotalBytes: number, dataCapBytes: number): Promise<void> {
    if (dataCapBytes === 0) {
      return; // Unlimited plan
    }

    const percentageUsed = (currentTotalBytes / dataCapBytes) * 100;

    // Hard Cap Breach (>= 100%)
    if (percentageUsed >= config.quota.hardCapThresholdPercent) {
      console.warn(`[Quota Hard Cap] User ${userId} EXCEEDED data cap! Used: ${currentTotalBytes} / Cap: ${dataCapBytes}`);
      await this.lockUserForQuotaExceeded(userId);
    }
  }

  /**
   * Locks the user across Redis, PostgreSQL, and revokes sessions from edge gateways
   */
  public static async lockUserForQuotaExceeded(userId: string): Promise<void> {
    // 1. Set atomic lock flag in Redis
    const lockKey = RedisKeys.userQuotaLocked(userId);
    await redis.set(lockKey, 'true', 'EX', 86400 * 30);

    // 2. Mark database user & subscription as QUOTA_EXCEEDED
    await db.query(
      `UPDATE users SET status = 'QUOTA_EXCEEDED', updated_at = NOW() WHERE id = $1`,
      [userId]
    );

    await db.query(
      `UPDATE bandwidth_cycle_usage 
       SET is_cap_exceeded = TRUE, cap_exceeded_at = NOW() 
       WHERE user_id = $1 AND is_cap_exceeded = FALSE`,
      [userId]
    );

    // 3. Mark all active peers for this user as QUOTA_LOCKED
    const peersRes = await db.query<VPNPeer>(
      `UPDATE vpn_peers 
       SET status = 'QUOTA_LOCKED', updated_at = NOW()
       WHERE user_id = $1 AND status = 'ACTIVE'
       RETURNING *`,
      [userId]
    );

    // 4. Teardown active sessions on edge nodes (WireGuard + V2Ray)
    for (const peer of peersRes.rows) {
      const nodeRes = await db.query<VPNNode>(`SELECT * FROM vpn_nodes WHERE id = $1`, [peer.node_id]);
      if (nodeRes.rowCount && nodeRes.rowCount > 0) {
        const node = nodeRes.rows[0];
        if (peer.protocol === 'WIREGUARD' && peer.client_public_key) {
          console.log(`[Quota Enforcer] Revoking WireGuard peer ${peer.client_public_key} from node ${node.name}...`);
          await WireGuardService.removePeerFromEdgeNode(node, peer.client_public_key);
        } else if (peer.v2ray_uuid) {
          console.log(`[Quota Enforcer] Revoking V2Ray client ${peer.v2ray_uuid} from node ${node.name}...`);
          await V2RayService.removeClientFromEdgeNode(node, peer.v2ray_uuid);
        }
      }
    }

    try {
      const snapshot = await WebSocketService.getCurrentTelemetrySnapshot();
      WebSocketService.broadcast('bandwidth_update', snapshot);
    } catch (e) {}
  }

  /**
   * Re-enables a user after plan renewal or data top-up
   */
  public static async unlockUser(userId: string): Promise<void> {
    const lockKey = RedisKeys.userQuotaLocked(userId);
    await redis.del(lockKey);

    const userRes = await db.query('SELECT id, email, full_name FROM users WHERE id = $1', [userId]);
    const userEmail = userRes.rows[0]?.email || 'client@telecom.lk';

    await db.query(
      `UPDATE users SET status = 'ACTIVE', updated_at = NOW() WHERE id = $1`,
      [userId]
    );

    await db.query(
      `UPDATE user_subscriptions SET status = 'ACTIVE', updated_at = NOW() WHERE user_id = $1`,
      [userId]
    );

    await db.query(
      `UPDATE bandwidth_cycle_usage 
       SET is_cap_exceeded = FALSE, cap_exceeded_at = NULL 
       WHERE user_id = $1`,
      [userId]
    );

    const peersRes = await db.query<VPNPeer>(
      `UPDATE vpn_peers 
       SET status = 'ACTIVE', updated_at = NOW()
       WHERE user_id = $1
       RETURNING *`,
      [userId]
    );

    // Re-register peers on edge nodes
    for (const peer of peersRes.rows) {
      const nodeRes = await db.query<VPNNode>(`SELECT * FROM vpn_nodes WHERE id = $1`, [peer.node_id]);
      if (nodeRes.rowCount && nodeRes.rowCount > 0) {
        const node = nodeRes.rows[0];
        if (peer.protocol === 'WIREGUARD' && peer.client_public_key && peer.assigned_internal_ip) {
          await WireGuardService.syncPeerToEdgeNode(node, {
            publicKey: peer.client_public_key,
            allowedIp: peer.assigned_internal_ip,
          });
        } else if (peer.v2ray_uuid) {
          console.log(`[UnlockUser] Re-enabling V2Ray client ${peer.v2ray_uuid} (${userEmail}) on node ${node.name}...`);
          await V2RayService.syncClientToEdgeNode(node, peer.v2ray_uuid, userEmail);
        }
      }
    }

    try {
      const snapshot = await WebSocketService.getCurrentTelemetrySnapshot();
      WebSocketService.broadcast('bandwidth_update', snapshot);
    } catch (e) {}
  }

  /**
   * Fast check if a user is currently locked by quota
   */
  public static async isUserQuotaLocked(userId: string): Promise<boolean> {
    const lockKey = RedisKeys.userQuotaLocked(userId);
    const locked = await redis.get(lockKey);
    return locked === 'true';
  }

  /**
   * Check and sweep all expired subscriptions (1 month / 30 days limit)
   * Disables user and revokes active VPN connection from edge nodes
   */
  public static async sweepExpiredSubscriptions(): Promise<number> {
    const expiredRes = await db.query<{ user_id: string; full_name: string; email: string }>(`
      SELECT us.user_id, u.full_name, u.email
      FROM user_subscriptions us
      JOIN users u ON u.id = us.user_id
      WHERE us.status = 'ACTIVE'
        AND us.billing_cycle_end < NOW()
    `);

    if (!expiredRes.rowCount || expiredRes.rowCount === 0) {
      return 0;
    }

    console.log(`[Expiry Sweeper] Found ${expiredRes.rowCount} expired subscriptions past 1 month limit. Auto-disabling...`);

    for (const sub of expiredRes.rows) {
      console.log(`[Expiry Sweeper] Auto-disabling expired user ${sub.full_name} (${sub.email})...`);
      await this.lockUserForQuotaExceeded(sub.user_id);
      await db.query(`UPDATE user_subscriptions SET status = 'EXPIRED', updated_at = NOW() WHERE user_id = $1 AND status = 'ACTIVE'`, [sub.user_id]);
      await db.query(`UPDATE users SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1`, [sub.user_id]);
    }

    try {
      const snapshot = await WebSocketService.getCurrentTelemetrySnapshot();
      WebSocketService.broadcast('bandwidth_update', snapshot);
    } catch (e) {}

    return expiredRes.rowCount;
  }
}
