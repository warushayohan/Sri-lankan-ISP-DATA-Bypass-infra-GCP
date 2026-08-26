// ==============================================================================
// ISP Bug Hosts Presets Controller (Dialog, Mobitel, Airtel, Hutch)
// ==============================================================================
import { Request, Response } from 'express';
import { db } from '../config/database';
import { ISPBugHost } from '../models/types';

export class ISPController {
  /**
   * List all available ISP Bug Hosts categorized by provider
   */
  public static async listBugHosts(req: Request, res: Response): Promise<void> {
    try {
      const ispRes = await db.query<ISPBugHost>(
        `SELECT id, isp_name, package_name, bug_host, sni_server_name, ws_path, recommended_protocol
         FROM isp_bug_hosts
         WHERE is_active = TRUE
         ORDER BY isp_name, package_name ASC`
      );

      // Group by ISP provider for UI display
      const grouped: Record<string, ISPBugHost[]> = {};
      for (const host of ispRes.rows) {
        if (!grouped[host.isp_name]) {
          grouped[host.isp_name] = [];
        }
        grouped[host.isp_name].push(host);
      }

      res.json({
        total: ispRes.rowCount,
        presets: grouped,
        rawList: ispRes.rows,
      });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to retrieve ISP presets', message: err.message });
    }
  }
}
