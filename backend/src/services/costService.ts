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
  liveOnlinePeers?: number;
  registeredPeers?: number;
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
  monthlyGrossRevenueLkr: number;
  netGrossProfitUsd: number;
  grossMarginPercentage: number;
  optimalCapacityUsers?: number;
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
    let liveGcpMachineType = 'e2-micro';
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
        liveGcpMachineType = fullPath.split('/').pop() || 'e2-micro';
      }
    } catch (e) {
      liveGcpMachineType = 'e2-micro';
    }
    
    // 2. Query Total Active Users & Subscription Tiers for Revenue
    const revenueRes = await db.query(`
      SELECT 
        COUNT(u.id) as total_users,
        COALESCE(SUM(
          CASE 
            WHEN sp.currency = 'LKR' THEN (CASE WHEN sp.price_cents >= 10000 THEN sp.price_cents / 100.0 ELSE sp.price_cents * 1.0 END)
            WHEN sp.currency = 'USD' THEN (CASE WHEN sp.price_cents >= 10000 THEN sp.price_cents / 100.0 ELSE sp.price_cents * 1.0 END) * 328.0
            ELSE (CASE WHEN sp.price_cents >= 10000 THEN sp.price_cents / 100.0 ELSE sp.price_cents * 1.0 END)
          END
        ), 0) as total_lkr,
        COALESCE(SUM(
          CASE 
            WHEN sp.currency = 'LKR' THEN (CASE WHEN sp.price_cents >= 10000 THEN sp.price_cents / 100.0 ELSE sp.price_cents * 1.0 END) / 328.0
            WHEN sp.currency = 'USD' THEN (CASE WHEN sp.price_cents >= 10000 THEN sp.price_cents / 100.0 ELSE sp.price_cents * 1.0 END)
            ELSE (CASE WHEN sp.price_cents >= 10000 THEN sp.price_cents / 100.0 ELSE sp.price_cents * 1.0 END) / 328.0
          END
        ), 0) as total_usd
      FROM users u
      JOIN user_subscriptions us ON us.user_id = u.id AND us.status = 'ACTIVE'
      JOIN subscription_plans sp ON sp.id = us.plan_id
    `);
    const totalUsers = parseInt(revenueRes.rows[0]?.total_users || '0', 10);
    const grossRevenueLkr = Number(revenueRes.rows[0]?.total_lkr || 0);
    const grossRevenueUsd = Number(revenueRes.rows[0]?.total_usd || 0);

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

    const capacityMap: Record<string, number> = {
      'e2-micro': 30,
      'e2-small': 75,
      'e2-medium': 200,
      'e2-standard-2': 500,
    };
    const nodeMaxCapacity = capacityMap[liveGcpMachineType] || 30;

    // Check online transmitting peers from Redis
    const onlineKeys = await redis.keys(`*node:*:peer:*:online`);
    const nodeOnlineMap: Record<string, number> = {};
    for (const rawKey of onlineKeys) {
      const match = rawKey.match(/node:([^:]+):peer:/);
      if (match && match[1]) {
        nodeOnlineMap[match[1]] = (nodeOnlineMap[match[1]] || 0) + 1;
      }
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

      const pricing = CLOUD_PROVIDER_PRICING[node.provider] || CLOUD_PROVIDER_PRICING.GCP;
      let vmHourlyRate = pricing.vmHourlyRate;
      if (node.provider === 'GCP') {
        const gcpRates: Record<string, number> = {
          'e2-micro': 0.0084,   // ~$6.13/mo
          'e2-small': 0.0168,   // ~$12.26/mo
          'e2-medium': 0.0336,  // ~$24.50/mo
          'e2-standard-2': 0.067,
        };
        vmHourlyRate = gcpRates[liveGcpMachineType] || 0.0084;
      }

      const monthlyVm = vmHourlyRate * 730; // 730 hours in a month
      const monthlyEgress = txGb * pricing.egressPerGb;
      const nodeTotalCost = monthlyVm + monthlyEgress;

      totalVmCost += monthlyVm;
      totalEgressCost += monthlyEgress;

      const liveOnline = nodeOnlineMap[node.id] || 0;
      const registered = activePeerCountMap[node.id] || 0;
      const nodeMax = node.provider === 'GCP' ? nodeMaxCapacity : (node.max_peers || 1000);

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
        activePeers: liveOnline > 0 ? liveOnline : registered,
        liveOnlinePeers: liveOnline,
        registeredPeers: registered,
        maxPeers: nodeMax,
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

    const totalOptimalCapacity = Math.max(1, nodeMetrics.length) * nodeMaxCapacity;

    return {
      totalActiveUsers: totalUsers,
      totalRegisteredPeers: totalPeers,
      totalBandwidthUsedGb: totalBandwidthUsedGb,
      monthlyEgressCostUsd: Number(totalEgressCost.toFixed(2)),
      monthlyVmInfraCostUsd: Number((totalVmCost + controlPlaneFixedCost).toFixed(2)),
      totalEstimatedMonthlyCostUsd: Number(totalEstimatedMonthlyCost.toFixed(2)),
      monthlyGrossRevenueUsd: Number(grossRevenueUsd.toFixed(2)),
      monthlyGrossRevenueLkr: Number(grossRevenueLkr.toFixed(2)),
      netGrossProfitUsd: Number(netGrossProfit.toFixed(2)),
      grossMarginPercentage: Number(grossMargin.toFixed(1)),
      optimalCapacityUsers: totalOptimalCapacity,
      nodes: nodeMetrics,
    };
  }
}
