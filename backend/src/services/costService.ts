// ==============================================================================
// Multi-Cloud Cost & Infrastructure Monitoring Service
// Calculates AWS/GCP/Azure Egress costs, VM runtime expenses, and Revenue Margins
// ==============================================================================
import { db } from '../config/database';
import { redis } from '../config/redis';
import { CloudProvider, VPNNode } from '../models/types';

// Cloud Provider Unit Pricing Reference (USD)
const CLOUD_PROVIDER_PRICING: Record<CloudProvider, { egressPerGb: number; vmHourlyRate: number }> = {
  AWS: {
    egressPerGb: 0.09, // Internet Egress per GB
    vmHourlyRate: 0.0416, // t3.medium ~$30/mo
  },
  GCP: {
    egressPerGb: 0.085, // Internet Egress per GB
    vmHourlyRate: 0.0168, // e2-small ~$12.26/mo
  },
  AZURE: {
    egressPerGb: 0.087, // Internet Egress per GB
    vmHourlyRate: 0.040, // Standard_D2s_v5 ~$29/mo
  },
  ON_PREM: {
    egressPerGb: 0.01,
    vmHourlyRate: 0.01,
  },
};

const VAULT_REDIS_SHARED_HOURLY = 0.00; // All-in-one VM deployment, no separate control plane cost

export interface NodeHealthMetric {
  id: string;
  name: string;
  provider: CloudProvider;
  region: string;
  publicIp: string;
  machineType?: string;
  status: string;
  wireguardPort: number;
  v2rayPort: number;
  activePeers: number;
  maxPeers: number;
  uptimeHours: number;
  totalBytesTx: number;
  totalBytesRx: number;
  estimatedMonthlyCostUsd: number;
}

export interface SystemFinancialMetrics {
  totalActiveUsers: number;
  totalRegisteredPeers: number;
  totalBandwidthUsedGb: number;
  monthlyEgressCostUsd: number;
  monthlyVmInfraCostUsd: number;
  totalEstimatedMonthlyCostUsd: number;
  monthlyGrossRevenueUsd: number;
  netGrossProfitUsd: number;
  grossMarginPercentage: number;
  nodes: NodeHealthMetric[];
}

export class CostService {
  /**
   * Calculates comprehensive multi-cloud infrastructure and financial performance metrics
   */
  public static async getSystemMetrics(): Promise<SystemFinancialMetrics> {
    // 1. Query Node Stats
    const nodesRes = await db.query<VPNNode>(`SELECT * FROM vpn_nodes ORDER BY provider, name ASC`);
    
    // Fetch live GCP machine type if possible (assumes backend runs on GCP for now)
    let liveGcpMachineType = 'Unknown';
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1000);
      const mtRes = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/machine-type', {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      if (mtRes.ok) {
        const fullPath = await mtRes.text();
        liveGcpMachineType = fullPath.split('/').pop() || 'Unknown';
      }
    } catch (e) {
      // Ignore if not on GCP or metadata server unavailable
    }
    
    // 2. Query Total Active Users & Subscription Tiers for Revenue
    const revenueRes = await db.query(`
      SELECT 
        COUNT(u.id) as total_users,
        COALESCE(SUM(sp.price_cents), 0) as total_cents
      FROM users u
      JOIN user_subscriptions us ON us.user_id = u.id AND us.status = 'ACTIVE'
      JOIN subscription_plans sp ON sp.id = us.plan_id
    `);
    const totalUsers = parseInt(revenueRes.rows[0]?.total_users || '0', 10);
    const grossRevenueUsd = Number((parseInt(revenueRes.rows[0]?.total_cents || '0', 10) / 100).toFixed(2));

    // 3. Query Total Aggregated Bandwidth
    const bwRes = await db.query(`
      SELECT 
        COALESCE(SUM(bytes_downloaded), 0) as total_tx,
        COALESCE(SUM(bytes_uploaded), 0) as total_rx,
        COALESCE(SUM(total_bytes_used), 0) as total_used
      FROM bandwidth_cycle_usage
    `);
    const totalBytesUsed = Number(bwRes.rows[0]?.total_used || 0);
    const totalBandwidthUsedGb = Number((totalBytesUsed / (1024 ** 3)).toFixed(2));

    // 4. Calculate per-node usage and cost breakdown
    const nodeMetrics: NodeHealthMetric[] = [];
    let totalEgressCost = 0;
    let totalVmCost = 0;

    // Live peer count per node from vpn_peers table
    const activePeerCountRes = await db.query(`
      SELECT node_id, COUNT(id) as active_count 
      FROM vpn_peers 
      WHERE status = 'ACTIVE' 
      GROUP BY node_id
    `);
    const activePeerCountMap: Record<string, number> = {};
    for (const row of activePeerCountRes.rows) {
      activePeerCountMap[row.node_id] = parseInt(row.active_count, 10);
    }

    for (const node of nodesRes.rows) {
      // Query bandwidth logged for this node
      const nodeBwRes = await db.query(
        `SELECT COALESCE(SUM(bytes_tx), 0) as tx, COALESCE(SUM(bytes_rx), 0) as rx 
         FROM bandwidth_snapshots 
         WHERE node_id = $1`,
        [node.id]
      );
      const txBytes = Number(nodeBwRes.rows[0]?.tx || 0);
      const rxBytes = Number(nodeBwRes.rows[0]?.rx || 0);
      const txGb = txBytes / (1024 ** 3);

      const pricing = CLOUD_PROVIDER_PRICING[node.provider] || CLOUD_PROVIDER_PRICING.AWS;
      const monthlyVm = pricing.vmHourlyRate * 730; // 730 hours in a month
      const monthlyEgress = txGb * pricing.egressPerGb;
      const nodeTotalCost = monthlyVm + monthlyEgress;

      totalVmCost += monthlyVm;
      totalEgressCost += monthlyEgress;

      nodeMetrics.push({
        id: node.id,
        name: node.name,
        provider: node.provider,
        machineType: node.provider === 'GCP' ? liveGcpMachineType : undefined,
        region: node.region,
        publicIp: node.public_ip,
        status: node.status,
        wireguardPort: node.wireguard_port,
        v2rayPort: node.v2ray_port || 443,
        activePeers: activePeerCountMap[node.id] || 0,
        maxPeers: node.max_peers,
        uptimeHours: 730,
        totalBytesTx: txBytes,
        totalBytesRx: rxBytes,
        estimatedMonthlyCostUsd: Number(nodeTotalCost.toFixed(2)),
      });
    }

    const controlPlaneFixedCost = VAULT_REDIS_SHARED_HOURLY * 730;
    const totalEstimatedMonthlyCost = totalVmCost + totalEgressCost + controlPlaneFixedCost;
    const netGrossProfit = Math.max(0, grossRevenueUsd - totalEstimatedMonthlyCost);
    const grossMargin = grossRevenueUsd > 0 ? ((netGrossProfit / grossRevenueUsd) * 100) : 0;

    // Count registered peers
    const peersCountRes = await db.query(`SELECT COUNT(id) as cnt FROM vpn_peers WHERE status != 'REVOKED'`);
    const totalPeers = parseInt(peersCountRes.rows[0]?.cnt || '0', 10);

    return {
      totalActiveUsers: totalUsers,
      totalRegisteredPeers: totalPeers,
      totalBandwidthUsedGb: totalBandwidthUsedGb,
      monthlyEgressCostUsd: Number(totalEgressCost.toFixed(2)),
      monthlyVmInfraCostUsd: Number((totalVmCost + controlPlaneFixedCost).toFixed(2)),
      totalEstimatedMonthlyCostUsd: Number(totalEstimatedMonthlyCost.toFixed(2)),
      monthlyGrossRevenueUsd: grossRevenueUsd,
      netGrossProfitUsd: Number(netGrossProfit.toFixed(2)),
      grossMarginPercentage: Number(grossMargin.toFixed(1)),
      nodes: nodeMetrics,
    };
  }
}
