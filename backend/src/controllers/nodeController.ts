// ==============================================================================
// Multi-Cloud Edge Node & Telemetry Ingestion Controller
// ==============================================================================
import { Request, Response } from 'express';
import { db } from '../config/database';
import { config } from '../config/index';
import { BandwidthService } from '../services/bandwidthService';
import { IpRotationService } from '../services/ipRotationService';
import { NodeTelemetryPayload, VPNNode } from '../models/types';

export class NodeController {
  /**
   * List all available and healthy VPN edge nodes across AWS, GCP, and Azure
   */
  public static async listNodes(req: Request, res: Response): Promise<void> {
    try {
      const nodesRes = await db.query<VPNNode>(
        `SELECT id, name, provider, region, public_ip, wireguard_port, 
                wireguard_public_key, max_peers, current_active_peers, status, last_heartbeat
         FROM vpn_nodes
         WHERE status != 'OFFLINE' AND is_drain_mode = FALSE
         ORDER BY provider, region ASC`
      );

      res.json({ nodes: nodesRes.rows });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to retrieve VPN nodes', message: err.message });
    }
  }

  /**
   * Endpoint for Edge Daemon telemetry ingestion (Real-time delta bandwidth reporting)
   */
  public static async ingestTelemetry(req: Request, res: Response): Promise<void> {
    try {
      const nodeSecret = req.headers['x-node-secret'];
      if (!nodeSecret || nodeSecret !== config.nodes.apiSecret) {
        res.status(401).json({ error: 'Unauthorized: Invalid Node Secret' });
        return;
      }

      const payload: NodeTelemetryPayload = req.body;
      if (!payload || !payload.node_id || !Array.isArray(payload.peers)) {
        res.status(400).json({ error: 'Invalid telemetry payload structure' });
        return;
      }

      // Process bandwidth deltas asynchronously
      await BandwidthService.processTelemetry(payload);

      // Update Node Heartbeat and peer count
      await db.query(
        `UPDATE vpn_nodes 
         SET last_heartbeat = NOW(), 
             current_active_peers = $1,
             status = 'ONLINE',
             updated_at = NOW()
         WHERE name = $2 OR id::text = $2`,
        [payload.peers.length, payload.node_id]
      );

      res.status(200).json({ status: 'ACK', processedPeers: payload.peers.length });
    } catch (err: any) {
      console.error('[Telemetry Error]:', err);
      res.status(500).json({ error: 'Failed to process telemetry', message: err.message });
    }
  }

  /**
   * Node status ping / health check endpoint
   */
  public static async healthPing(req: Request, res: Response): Promise<void> {
    res.json({ status: 'HEALTHY', timestamp: new Date().toISOString() });
  }

  /**
   * 1-Click Anti-ISP Block Server IP Rotation
   */
  public static async rotateIp(req: Request, res: Response): Promise<void> {
    try {
      const nodeId = req.params.nodeId;
      const customIp = req.body?.newIp;

      const result = await IpRotationService.rotateNodePublicIp(nodeId, customIp);
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to rotate server IP', message: err.message });
    }
  }
}
