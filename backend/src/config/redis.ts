// ==============================================================================
// Redis Client for Real-Time Bandwidth Counters & Rate Limiting
// ==============================================================================
import Redis from 'ioredis';
import { config } from './index';

const isTest = process.env.NODE_ENV === 'test';

export const redis = new Redis({
  host: config.redis.host,
  port: config.redis.port,
  password: config.redis.password,
  db: config.redis.db,
  keyPrefix: config.redis.keyPrefix,
  lazyConnect: isTest,
  enableOfflineQueue: !isTest,
  retryStrategy(times) {
    if (isTest) return null; // Don't retry during tests
    const delay = Math.min(times * 100, 3000);
    return delay;
  },
  maxRetriesPerRequest: isTest ? 0 : 3,
});

if (!isTest) {
  redis.on('connect', () => {
    console.log('[Redis] Connected to Redis cluster/instance successfully.');
  });

  redis.on('error', (err) => {
    console.error('[Redis] Error occurred in Redis connection:', err);
  });
}

export const RedisKeys = {
  userCycleUsage: (userId: string) => `user:${userId}:bandwidth:cycle`,
  peerMapping: (publicKey: string) => `peer:map:${publicKey}`,
  nodeActivePeers: (nodeId: string) => `node:${nodeId}:active_peers`,
  userQuotaLocked: (userId: string) => `user:${userId}:quota_locked`,
  userActivePlan: (userId: string) => `user:${userId}:active_plan`,
};
