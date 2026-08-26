// ==============================================================================
// Quota Gate Middleware
// ==============================================================================
import { Response, NextFunction } from 'express';
import { AuthRequest } from './authMiddleware';
import { QuotaEnforcerService } from '../services/quotaEnforcerService';
import { BandwidthService } from '../services/bandwidthService';

export const checkQuotaStatus = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const userId = req.user.id;

  // 1. Check fast Redis lock flag
  const isLocked = await QuotaEnforcerService.isUserQuotaLocked(userId);
  if (isLocked) {
    res.status(403).json({
      error: 'Data cap exceeded',
      code: 'QUOTA_EXCEEDED',
      message: 'You have reached your monthly VPN bandwidth limit. Please upgrade your plan or purchase a data top-up.',
    });
    return;
  }

  // 2. Double check usage summary
  const summary = await BandwidthService.getUserUsageSummary(userId);
  if (summary.isCapExceeded) {
    res.status(403).json({
      error: 'Data cap exceeded',
      code: 'QUOTA_EXCEEDED',
      message: 'You have reached your monthly VPN bandwidth limit.',
      usage: summary,
    });
    return;
  }

  next();
};
