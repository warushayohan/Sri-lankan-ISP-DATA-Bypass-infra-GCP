import path from 'path';
import fs from 'fs';
import http from 'http';
import express, { Express, Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import cron from 'node-cron';
import axios from 'axios';
import { config } from './config/index';
import { db } from './config/database';
import { vaultService } from './config/vault';
import { redis } from './config/redis';

// Controllers & Middleware
import { AuthController } from './controllers/authController';
import { PeerController } from './controllers/peerController';
import { NodeController } from './controllers/nodeController';
import { ISPController } from './controllers/ispController';
import { MetricsController } from './controllers/metricsController';
import { PlansController } from './controllers/plansController';
import { authenticateToken, AuthRequest } from './middleware/authMiddleware';
import { checkQuotaStatus } from './middleware/quotaMiddleware';
import { BandwidthService } from './services/bandwidthService';
import { QuotaEnforcerService } from './services/quotaEnforcerService';
import { WebSocketService } from './services/websocketService';
import { V2RayService } from './services/v2rayService';

const app: Express = express();
const server = http.createServer(app);
WebSocketService.init(server);

// Security & Parsing Middleware
app.use(
  helmet({
    contentSecurityPolicy: false, // Allow inline QR code and CDN fonts for web portal
  })
);
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '2mb' }));

// Block Direct IP Access (Enforce Cloudflare WAF/Policies)
app.use((req: Request, res: Response, next: NextFunction) => {
  // Allow health checks, internal local requests, and node daemon telemetry
  if (
    req.path === '/health' ||
    req.ip === '127.0.0.1' ||
    req.ip === '::1' ||
    req.path.startsWith('/api/nodes/telemetry')
  ) {
    return next();
  }

  const hostHeader = (req.headers.host || '').split(':')[0].toLowerCase();
  const isDirectIp = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostHeader);
  const hasCloudflareHeader = Boolean(req.headers['cf-ray'] || req.headers['cf-connecting-ip']);
  const configuredDomain = process.env.APP_DOMAIN || '';
  const dashboardUrl = process.env.DASHBOARD_URL || (configuredDomain ? `https://dashboard.${configuredDomain}` : '');

  // Block dashboard access on apex domain if configured (dashboard is intended on dashboard.domain)
  if (configuredDomain && (hostHeader === configuredDomain || hostHeader === `www.${configuredDomain}`)) {
    return res.status(404).send(`
      <!DOCTYPE html>
      <html lang="en">
      <head><meta charset="UTF-8"><title>404 Not Found</title></head>
      <body style="background:#0f172a;color:#94a3b8;font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
        <div style="text-align:center;padding:2rem;">
          <h1 style="color:#f8fafc;font-size:2rem;margin-bottom:0.5rem;">404 Not Found</h1>
          <p>The dashboard is not accessible on this domain.</p>
        </div>
      </body>
      </html>
    `);
  }

  // If accessed directly via raw IP address without Cloudflare proxy
  if (isDirectIp && !hasCloudflareHeader && (process.env.ENFORCE_CLOUDFLARE === 'true' || configuredDomain)) {
    const targetUrl = dashboardUrl ? `${dashboardUrl}${req.originalUrl}` : '#';
    return res.status(403).send(`
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>403 Forbidden - Direct IP Access Blocked</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
          .card { text-align: center; max-width: 500px; padding: 2.5rem; background: #1e293b; border-radius: 1rem; border: 1px solid #334155; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.5); }
          h2 { color: #f43f5e; margin-top: 0; }
          p { color: #94a3b8; line-height: 1.6; }
          .btn { display: inline-block; margin-top: 1rem; padding: 0.75rem 1.5rem; background: #3b82f6; color: white; border-radius: 0.5rem; text-decoration: none; font-weight: 600; }
          .btn:hover { background: #2563eb; }
        </style>
      </head>
      <body>
        <div class="card">
          <h2>403 Forbidden</h2>
          <p>Direct access via server IP address is restricted to protect security policies.</p>
          ${dashboardUrl ? `<p>Please access the dashboard using the official domain:</p><a class="btn" href="${targetUrl}">Go to Official Dashboard</a>` : ''}
        </div>
      </body>
      </html>
    `);
  }

  next();
});

// Serve Web Portal Static Frontend
const candidatePaths = [
  path.resolve(__dirname, '../../web-portal'),
  path.resolve(__dirname, '../web-portal'),
  path.resolve(process.cwd(), 'web-portal'),
  path.resolve(process.cwd(), '../web-portal'),
  '/app/web-portal',
];
const webPortalPath = candidatePaths.find((p) => fs.existsSync(p)) || candidatePaths[0];
app.use(express.static(webPortalPath));

// Rate Limiting
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' },
});
app.use('/api/', apiLimiter);

// -----------------------------------------------------------------------------
// Health Check Routes
// -----------------------------------------------------------------------------
app.get('/health', async (req: Request, res: Response) => {
  const dbOk = await db.healthCheck();
  const redisOk = redis.status === 'ready';

  const isHealthy = dbOk && redisOk;
  res.status(isHealthy ? 200 : 503).json({
    status: isHealthy ? 'UP' : 'DOWN',
    postgres: dbOk ? 'CONNECTED' : 'DISCONNECTED',
    redis: redisOk ? 'CONNECTED' : 'DISCONNECTED',
    vault: config.vault.enabled ? 'ENABLED' : 'FALLBACK_LOCAL',
    timestamp: new Date().toISOString(),
  });
});

// -----------------------------------------------------------------------------
// 1. Auth & User Routes
// -----------------------------------------------------------------------------
app.post('/api/auth/register', AuthController.register);
app.post('/api/auth/login', AuthController.login);
app.get('/api/auth/profile', authenticateToken as any, AuthController.getProfile as any);

// -----------------------------------------------------------------------------
// 2. Multi-Cloud Edge Nodes, ISP Bug Hosts & Cost Metrics Routes
// -----------------------------------------------------------------------------
app.get('/api/nodes', NodeController.listNodes);
app.post('/api/nodes/telemetry', NodeController.ingestTelemetry);
app.get('/api/isp/bug-hosts', ISPController.listBugHosts);
app.get('/api/admin/metrics', MetricsController.getMetrics);
app.post('/api/admin/onboard', MetricsController.adminOnboardClient);
app.get('/api/admin/clients', MetricsController.listAllClients);
app.delete('/api/admin/clients/:userId', MetricsController.deleteClient);
app.post('/api/admin/clients/:userId/tunnels', MetricsController.addTunnelToClient);
app.post('/api/admin/clients/:userId/toggle-status', MetricsController.toggleClientStatus);
app.put('/api/admin/clients/:userId/subscription', MetricsController.editClientSubscription);
app.get('/api/admin/tunnels/:peerId/profile', MetricsController.getClientTunnelProfile);
app.delete('/api/admin/tunnels/:peerId', MetricsController.deleteTunnel);
app.get('/api/admin/plans', PlansController.listPlans);
app.post('/api/admin/plans', PlansController.createPlan);
app.put('/api/admin/plans/:planId', PlansController.updatePlan);
app.delete('/api/admin/plans/:planId', PlansController.deletePlan);
app.post('/api/nodes/:nodeId/rotate-ip', NodeController.rotateIp);

// -----------------------------------------------------------------------------
// 3. Multi-Protocol VPN Device & Peer Management (WireGuard + V2Ray)
// -----------------------------------------------------------------------------
app.get('/api/peers', authenticateToken as any, PeerController.listPeers as any);
app.post(
  '/api/peers',
  authenticateToken as any,
  checkQuotaStatus as any,
  PeerController.createPeer as any
);
app.get('/api/peers/:peerId/config', authenticateToken as any, PeerController.downloadConfigFile as any);
app.delete('/api/peers/:peerId', authenticateToken as any, PeerController.deletePeer as any);

// Global Error Handler
app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
  console.error('[Unhandled Server Error]:', err);
  res.status(500).json({ error: 'Internal Server Error', message: err.message });
});

// -----------------------------------------------------------------------------
// Background Schedulers (Redis -> Postgres Sync & Health Monitoring)
// -----------------------------------------------------------------------------
// Flush real-time Redis bandwidth counters to PostgreSQL every 2 minutes
cron.schedule('*/2 * * * *', async () => {
  try {
    await BandwidthService.flushRedisUsageToPostgres();
  } catch (err) {
    console.error('[Cron Error] Failed to flush Redis usage to Postgres:', err);
  }
});

// Mark edge nodes without heartbeat in 2 minutes as OFFLINE
cron.schedule('*/1 * * * *', async () => {
  try {
    await db.query(`
      UPDATE vpn_nodes 
      SET status = 'OFFLINE', updated_at = NOW() 
      WHERE last_heartbeat < NOW() - INTERVAL '3 minutes' AND status = 'ONLINE'
    `);
  } catch (err) {
    console.error('[Cron Error] Node heartbeat check failed:', err);
  }
});

// Poll V2Ray bandwidth stats from all active nodes every 10 seconds
cron.schedule('*/10 * * * * *', async () => {
  try {
    await BandwidthService.pollV2RayStats();
  } catch (err) {
    console.error('[Cron Error] V2Ray stats polling failed:', err);
  }
});

// Auto-disable subscriptions past their 1-month (30-day) validity limit
cron.schedule('*/10 * * * *', async () => {
  try {
    await QuotaEnforcerService.sweepExpiredSubscriptions();
  } catch (err) {
    console.error('[Cron Error] Expired subscription sweeper failed:', err);
  }
});

// Fallback Route for SPA / Web Portal
app.get('*', (req: Request, res: Response) => {
  if (req.path.startsWith('/api/')) {
    res.status(404).json({ error: 'Endpoint not found' });
    return;
  }
  const indexPath = path.join(webPortalPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.status(404).send('Web Portal Index Not Found');
  }
});

// -----------------------------------------------------------------------------
// Application Bootstrap
// -----------------------------------------------------------------------------
const startServer = async () => {
  try {
    // 1. Initialize Vault connection
    await vaultService.initialize();

    // 2. Ensure database schema updates & auto-detect public IP
    try {
      await db.query(`ALTER TABLE vpn_peers ADD COLUMN IF NOT EXISTS server_address VARCHAR(255);`);
    } catch (dbErr) {
      console.warn('[DB Init] server_address column migration check:', dbErr);
    }

    try {
      let detectedIp = '';
      try {
        const metaResp = await axios.get('http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip', {
          headers: { 'Metadata-Flavor': 'Google' },
          timeout: 2000,
        });
        if (metaResp.data && typeof metaResp.data === 'string') {
          detectedIp = metaResp.data.trim();
        }
      } catch {}

      if (!detectedIp) {
        try {
          const ipResp = await axios.get('https://api.ipify.org', { timeout: 3000 });
          if (ipResp.data) detectedIp = String(ipResp.data).trim();
        } catch {}
      }

      if (detectedIp) {
        console.log(`[Auto-Detect] Node Public IP dynamically resolved to: ${detectedIp}`);
        await db.query(
          `UPDATE vpn_nodes SET public_ip = $1, status = 'ONLINE', updated_at = NOW() WHERE provider = 'GCP' OR name LIKE 'gcp%'`,
          [detectedIp]
        );
      }
    } catch (ipErr) {
      console.warn('[Auto-Detect] Public IP discovery:', ipErr);
    }

    // 3. Start HTTP & WebSocket Listener
    server.listen(config.port, async () => {
      console.log(`====================================================`);
      console.log(`  VPN Control Plane & WebSocket Engine Started     `);
      console.log(`  Port: ${config.port} | Mode: ${config.env}       `);
      console.log(`====================================================`);

      // 4. Auto-sync active V2Ray clients to edge node daemons
      await V2RayService.syncAllActiveClientsToNodes();
    });
  } catch (error) {
    console.error('Fatal initialization error:', error);
    process.exit(1);
  }
};

startServer();

export default app;
