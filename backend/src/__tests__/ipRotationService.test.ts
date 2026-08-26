import { IpRotationService } from '../services/ipRotationService';
import { db } from '../config/database';
import { redis } from '../config/redis';

jest.mock('../config/database');
jest.mock('../config/redis');

describe('IpRotationService Unit Tests', () => {
  const sampleNodeId = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';
  const mockNode = {
    id: sampleNodeId,
    name: 'aws-us-east-1-node-01',
    provider: 'AWS',
    region: 'us-east-1',
    public_ip: '54.210.120.45',
    wireguard_port: 51820,
    v2ray_port: 443,
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should rotate a blocked node IP to a clean cloud Public IP', async () => {
    (db.query as jest.Mock).mockImplementation((query: string) => {
      if (query.includes('SELECT * FROM vpn_nodes')) {
        return Promise.resolve({ rowCount: 1, rows: [mockNode] });
      }
      if (query.includes('UPDATE vpn_nodes')) {
        return Promise.resolve({ rowCount: 1 });
      }
      if (query.includes('SELECT COUNT(id)')) {
        return Promise.resolve({ rowCount: 1, rows: [{ peer_count: '15' }] });
      }
      return Promise.resolve({ rowCount: 0, rows: [] });
    });

    (redis.keys as jest.Mock).mockResolvedValue(['peer:map:pub1', 'peer:map:pub2']);
    (redis.del as jest.Mock).mockResolvedValue(2);

    const result = await IpRotationService.rotateNodePublicIp(sampleNodeId);

    expect(result.status).toBe('SUCCESS');
    expect(result.oldPublicIp).toBe('54.210.120.45');
    expect(result.newPublicIp).toBeDefined();
    expect(result.newPublicIp).not.toBe(result.oldPublicIp);
    expect(result.affectedPeersCount).toBe(15);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE vpn_nodes'),
      expect.arrayContaining([result.newPublicIp, sampleNodeId])
    );
  });

  it('should accept a custom clean IP when specified', async () => {
    (db.query as jest.Mock).mockImplementation((query: string) => {
      if (query.includes('SELECT * FROM vpn_nodes')) {
        return Promise.resolve({ rowCount: 1, rows: [mockNode] });
      }
      return Promise.resolve({ rowCount: 1, rows: [{ peer_count: '0' }] });
    });

    const customCleanIp = '52.91.200.10';
    const result = await IpRotationService.rotateNodePublicIp(sampleNodeId, customCleanIp);

    expect(result.newPublicIp).toBe(customCleanIp);
    expect(result.message).toContain(customCleanIp);
  });
});
