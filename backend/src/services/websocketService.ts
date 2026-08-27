// ==============================================================================
// WebSocket Real-Time Telemetry Streaming Service
// Broadcasts sub-second bandwidth deltas and quota updates to Connected Admin Dashboards
// ==============================================================================
import { Server as HttpServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { db } from '../config/database';
import { redis, RedisKeys } from '../config/redis';

export interface TelemetryBroadcastMessage {
  event: 'bandwidth_update' | 'quota_alert' | 'peer_activity' | 'system_metrics' | 'init';
  timestamp: string;
  data: any;
}

export class WebSocketService {
  private static wss: WebSocketServer | null = null;
  private static clients: Set<WebSocket> = new Set();

  /**
   * Initialize WebSocket server attached to HTTP server
   */
  public static init(server: HttpServer): void {
    this.wss = new WebSocketServer({ server, path: '/ws/telemetry' });

    this.wss.on('connection', async (ws: WebSocket, req) => {
      this.clients.add(ws);
      console.log(`[WebSocket] Admin client connected from ${req.socket.remoteAddress}. Active clients: ${this.clients.size}`);

      // Send initial state snapshot immediately
      try {
        const snapshot = await this.getCurrentTelemetrySnapshot();
        ws.send(JSON.stringify({
          event: 'init',
          timestamp: new Date().toISOString(),
          data: snapshot,
        }));
      } catch (err) {
        console.warn('[WebSocket] Failed to send initial snapshot:', err);
      }

      ws.on('message', async (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.action === 'ping') {
            ws.send(JSON.stringify({ event: 'pong', timestamp: new Date().toISOString() }));
          } else if (msg.action === 'refresh') {
            const snapshot = await this.getCurrentTelemetrySnapshot();
            ws.send(JSON.stringify({ event: 'init', timestamp: new Date().toISOString(), data: snapshot }));
          }
        } catch {
          // Ignore invalid JSON
        }
      });

      ws.on('close', () => {
        this.clients.delete(ws);
        console.log(`[WebSocket] Client disconnected. Remaining clients: ${this.clients.size}`);
      });

      ws.on('error', (err) => {
        console.warn('[WebSocket] Client error:', err.message);
        this.clients.delete(ws);
      });
    });

    // Keepalive heartbeat every 30 seconds
    setInterval(() => {
      if (!this.wss) return;
      for (const client of this.clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.ping();
        }
      }
    }, 30000);

    console.log('[WebSocket] Real-time telemetry engine active on /ws/telemetry');
  }

  /**
   * Broadcast telemetry message to all connected clients
   */
  public static broadcast(event: TelemetryBroadcastMessage['event'], data: any): void {
    if (!this.wss || this.clients.size === 0) return;

    const payload = JSON.stringify({
      event,
      timestamp: new Date().toISOString(),
      data,
    });

    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(payload);
        } catch (err) {
          console.warn('[WebSocket] Broadcast error to client:', err);
        }
      }
    }
  }

  /**
   * Fetch complete current snapshot of bandwidth & client metrics
   */
  public static async getCurrentTelemetrySnapshot(): Promise<any> {
    const clientsRes = await db.query(`
      SELECT 
        u.id,
        u.email,
        u.full_name,
        u.status as user_status,
        sp.name as plan_name,
        sp.code as plan_code,
        sp.data_cap_bytes,
        COALESCE(bw.total_bytes_used, 0) as total_bytes_used,
        COALESCE(bw.is_cap_exceeded, false) as is_cap_exceeded
      FROM users u
      LEFT JOIN user_subscriptions us ON us.user_id = u.id AND us.status = 'ACTIVE'
      LEFT JOIN subscription_plans sp ON sp.id = us.plan_id
      LEFT JOIN bandwidth_cycle_usage bw ON bw.user_id = u.id
      ORDER BY u.created_at DESC
    `);

    let totalUsedBytes = 0;
    let totalCapBytes = 0;

    const enrichedClients = await Promise.all(clientsRes.rows.map(async (client) => {
      const userCycleKey = RedisKeys.userCycleUsage(client.id);
      const cached = await redis.hgetall(userCycleKey);
      let liveBytes = Number(client.total_bytes_used || 0);
      if (cached && cached.total_bytes) {
        liveBytes = Math.max(liveBytes, parseInt(cached.total_bytes, 10));
      }

      const capBytes = Number(client.data_cap_bytes || 0);
      totalUsedBytes += liveBytes;
      if (capBytes > 0) totalCapBytes += capBytes;

      return {
        ...client,
        total_bytes_used: liveBytes,
      };
    }));

    return {
      totalUsedBytes,
      totalCapBytes,
      activeClientsCount: enrichedClients.filter(c => c.user_status === 'ACTIVE').length,
      clients: enrichedClients,
    };
  }
}
