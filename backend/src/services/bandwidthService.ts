// ==============================================================================
// Real-Time Bandwidth Tracking Service (Redis In-Memory & Postgres Sync)
// ==============================================================================
import axios from 'axios';
import { config } from '../config/index';
import { db } from '../config/database';
import { redis, RedisKeys } from '../config/redis';
import { QuotaEnforcerService } from './quotaEnforcerService';
import { WebSocketService } from './websocketService';
import { BandwidthUsageSummary, NodeTelemetryPayload, PeerTelemetryDelta } from '../models/types';

export class BandwidthService {
  /**
   * Resolve peer metadata and subscription info (Cached in Redis for high throughput)
   */
  private static async getPeerMetadata(publicKey: string): Promise<{
    userId: string;
    peerId: string;
    nodeId: string;
    dataCapBytes: number;
  } | null> {
    const mapKey = RedisKeys.peerMapping(publicKey);
    const cached = await redis.get(mapKey);
    if (cached) {
      return JSON.parse(cached);
    }

    const query = `
      SELECT 
        p.id AS peer_id,
        p.user_id,
        p.node_id,
        sp.data_cap_bytes
      FROM vpn_peers p
      JOIN users u ON u.id = p.user_id
      JOIN user_subscriptions us ON us.user_id = u.id AND us.status = 'ACTIVE'
      JOIN subscription_plans sp ON sp.id = us.plan_id
      WHERE p.client_public_key = $1 
         OR (p.v2ray_uuid IS NOT NULL AND p.v2ray_uuid::text = $1)
         OR u.email = $1
      LIMIT 1
    `;
    const res = await db.query(query, [publicKey]);
    if (res.rowCount === 0) {
      return null;
    }

    const meta = {
      userId: res.rows[0].user_id,
      peerId: res.rows[0].peer_id,
      nodeId: res.rows[0].node_id,
      dataCapBytes: Number(res.rows[0].data_cap_bytes),
    };

    // Cache mapping in Redis for 10 minutes
    await redis.set(mapKey, JSON.stringify(meta), 'EX', 600);
    return meta;
  }

  /**
   * Ingest real-time telemetry streaming from WireGuard edge node daemon
   */
  public static async processTelemetry(payload: NodeTelemetryPayload): Promise<void> {
    const { node_id, peers } = payload;
    const now = new Date();

    for (const delta of peers) {
      const meta = await this.getPeerMetadata(delta.public_key);
      if (!meta) continue;

      const totalDelta = delta.delta_rx + delta.delta_tx;
      if (totalDelta <= 0) continue;

      const userCycleKey = RedisKeys.userCycleUsage(meta.userId);

      // 1. Atomic increments in Redis
      const pipeline = redis.pipeline();
      pipeline.hincrby(userCycleKey, 'bytes_rx', delta.delta_rx);
      pipeline.hincrby(userCycleKey, 'bytes_tx', delta.delta_tx);
      pipeline.hincrby(userCycleKey, 'total_bytes', totalDelta);
      pipeline.expire(userCycleKey, 86400 * 35); // Key lasts past billing cycle
      pipeline.set(`peer:${meta.peerId}:online`, '1', 'EX', 90);
      pipeline.set(`node:${meta.nodeId}:peer:${meta.peerId}:online`, '1', 'EX', 90);

      const results = await pipeline.exec();
      const currentTotalUsed = (results?.[2]?.[1] as number) || totalDelta;

      // 2. Perform Real-time Quota Check
      await QuotaEnforcerService.enforceUserCap(meta.userId, currentTotalUsed, meta.dataCapBytes);

      // 3. Queue snapshot for historical audit
      await db.query(
        `INSERT INTO bandwidth_snapshots (peer_id, node_id, bytes_rx, bytes_tx, recorded_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [meta.peerId, meta.nodeId, delta.delta_rx, delta.delta_tx, now]
      );
    }

    // 4. Stream real-time bandwidth update over WebSockets
    try {
      const snapshot = await WebSocketService.getCurrentTelemetrySnapshot();
      WebSocketService.broadcast('bandwidth_update', snapshot);
    } catch (err) {
      console.warn('[BandwidthService] WebSocket broadcast error:', err);
    }
  }

  /**
   * Get user's current billing cycle bandwidth summary
   */
  public static async getUserUsageSummary(userId: string): Promise<BandwidthUsageSummary> {
    const userCycleKey = RedisKeys.userCycleUsage(userId);
    const cachedStats = await redis.hgetall(userCycleKey);

    let totalBytesUsed = 0;
    if (cachedStats && cachedStats.total_bytes) {
      totalBytesUsed = parseInt(cachedStats.total_bytes, 10);
    } else {
      // Fallback to PostgreSQL
      const dbUsage = await db.query(
        `SELECT total_bytes_used FROM bandwidth_cycle_usage 
         WHERE user_id = $1 
         ORDER BY cycle_end DESC LIMIT 1`,
        [userId]
      );
      if (dbUsage.rowCount && dbUsage.rowCount > 0) {
        totalBytesUsed = Number(dbUsage.rows[0].total_bytes_used);
      }
    }

    // Fetch Plan Limit
    const planRes = await db.query(
      `SELECT sp.data_cap_bytes 
       FROM user_subscriptions us 
       JOIN subscription_plans sp ON sp.id = us.plan_id 
       WHERE us.user_id = $1 AND us.status = 'ACTIVE' LIMIT 1`,
      [userId]
    );

    const dataCapBytes = planRes.rowCount && planRes.rowCount > 0 ? Number(planRes.rows[0].data_cap_bytes) : 0;
    const isCapExceeded = dataCapBytes > 0 && totalBytesUsed >= dataCapBytes;
    const percentageUsed = dataCapBytes > 0 ? Math.min(100, (totalBytesUsed / dataCapBytes) * 100) : 0;
    const remainingBytes = dataCapBytes > 0 ? Math.max(0, dataCapBytes - totalBytesUsed) : -1; // -1 for unlimited

    return {
      userId,
      usedBytes: totalBytesUsed,
      capBytes: dataCapBytes,
      percentageUsed: Number(percentageUsed.toFixed(2)),
      isCapExceeded,
      remainingBytes,
    };
  }

  /**
   * Periodic synchronization of Redis counters into PostgreSQL
   */
  public static async flushRedisUsageToPostgres(): Promise<void> {
    const keys = await redis.keys(`${redis.options.keyPrefix || ''}user:*:bandwidth:cycle`);
    const prefixLen = (redis.options.keyPrefix || '').length;

    for (const rawKey of keys) {
      const key = rawKey.substring(prefixLen);
      const match = key.match(/^user:([a-f0-9-]+):bandwidth:cycle$/);
      if (!match) continue;

      const userId = match[1];
      const stats = await redis.hgetall(key);
      if (!stats || !stats.bytes_rx || !stats.bytes_tx) continue;

      const bytesRx = parseInt(stats.bytes_rx, 10);
      const bytesTx = parseInt(stats.bytes_tx, 10);

      // Find active subscription
      const subRes = await db.query(
        `SELECT id, billing_cycle_start, billing_cycle_end 
         FROM user_subscriptions 
         WHERE user_id = $1 AND status = 'ACTIVE' 
         LIMIT 1`,
        [userId]
      );

      if (subRes.rowCount && subRes.rowCount > 0) {
        const sub = subRes.rows[0];
        await db.query(
          `INSERT INTO bandwidth_cycle_usage 
             (user_id, subscription_id, cycle_start, cycle_end, bytes_downloaded, bytes_uploaded, last_synced_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT (user_id, cycle_start, cycle_end)
           DO UPDATE SET 
             bytes_downloaded = $5,
             bytes_uploaded = $6,
             last_synced_at = NOW()`,
          [userId, sub.id, sub.billing_cycle_start, sub.billing_cycle_end, bytesTx, bytesRx]
        );
      }
    }
  }

  /**
   * Poll V2Ray/Xray stats from all active nodes and process telemetry
   */
  public static async pollV2RayStats(): Promise<void> {
    const nodesRes = await db.query(`SELECT * FROM vpn_nodes WHERE status = 'ONLINE'`);
    for (const node of nodesRes.rows) {
      if (!node.daemon_api_endpoint) continue;
      
      try {
        const url = `${node.daemon_api_endpoint}/stats`;
        const { data } = await axios.get(url, {
          headers: { 'X-Node-Secret': config.nodes.apiSecret },
          timeout: 4000
        });
        
        if (!data || !data.stats) continue;

        const deltas: PeerTelemetryDelta[] = [];
        for (const [key, value] of Object.entries(data.stats)) {
           // Format: user>>>UUID>>>traffic>>>downlink
           const parts = key.split('>>>');
           if (parts.length === 4 && parts[0] === 'user' && parts[2] === 'traffic') {
             const uuid = parts[1];
             const direction = parts[3]; // 'downlink' or 'uplink'

             const redisKey = `node:${node.id}:stat:${key}`;
             const lastValStr = await redis.get(redisKey);
             const lastVal = lastValStr ? parseInt(lastValStr, 10) : 0;
             const currentVal = value as number;

             if (currentVal >= lastVal) {
                const diff = currentVal - lastVal;
                if (diff > 0) {
                   let existingIndex = deltas.findIndex(d => d.public_key === uuid);
                   if (existingIndex === -1) {
                      deltas.push({ public_key: uuid, delta_rx: 0, delta_tx: 0, total_rx: 0, total_tx: 0 });
                      existingIndex = deltas.length - 1;
                   }
                   const existing = deltas[existingIndex];
                   if (direction === 'downlink') {
                       existing.delta_rx += diff;
                       existing.total_rx = currentVal;
                   }
                   if (direction === 'uplink') {
                       existing.delta_tx += diff;
                       existing.total_tx = currentVal;
                   }
                }
             }
             await redis.set(redisKey, currentVal.toString(), 'EX', 86400); // 1 day
           }
        }
        
        if (deltas.length > 0) {
           await this.processTelemetry({
             node_id: node.id,
             timestamp: Math.floor(Date.now() / 1000),
             peers: deltas
           });
        }
      } catch (err: any) {
         console.warn(`[BandwidthService] Failed to poll V2Ray stats from node ${node.id}:`, err.message);
      }
    }
  }
}
