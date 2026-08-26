import { WireGuardService } from '../services/wireguardService';

describe('WireGuardService Unit Tests', () => {
  describe('Key Generation', () => {
    it('should generate a valid Curve25519 base64 key pair', () => {
      const keys = WireGuardService.generateKeyPair();
      expect(keys).toBeDefined();
      expect(keys.privateKey).toBeDefined();
      expect(keys.publicKey).toBeDefined();
      expect(typeof keys.privateKey).toBe('string');
      expect(typeof keys.publicKey).toBe('string');
      // Base64 32-byte key should be 44 chars long with trailing '='
      expect(keys.privateKey.length).toBe(44);
      expect(keys.publicKey.length).toBe(44);
    });

    it('should generate a valid 32-byte Preshared Key (PSK)', () => {
      const psk = WireGuardService.generatePresharedKey();
      expect(psk).toBeDefined();
      expect(typeof psk).toBe('string');
      expect(psk.length).toBe(44);
    });
  });

  describe('Client Config Builder', () => {
    it('should construct a valid WireGuard client .conf file string', () => {
      const config = WireGuardService.buildClientConfigFile({
        clientPrivateKey: 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789+abcdef=',
        assignedIp: '10.8.1.5/32',
        dnsServers: ['1.1.1.1', '1.0.0.1'],
        serverPublicKey: 'zYxWvUtSrQpOnMlKjIhGfEdCbA9876543210+fedcba=',
        presharedKey: '123456789012345678901234567890123456789012=',
        serverEndpoint: '54.210.120.45:51820',
        allowedIps: ['0.0.0.0/0', '::/0'],
      });

      expect(config).toContain('[Interface]');
      expect(config).toContain('PrivateKey = aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789+abcdef=');
      expect(config).toContain('Address = 10.8.1.5/32');
      expect(config).toContain('DNS = 1.1.1.1, 1.0.0.1');
      expect(config).toContain('[Peer]');
      expect(config).toContain('PublicKey = zYxWvUtSrQpOnMlKjIhGfEdCbA9876543210+fedcba=');
      expect(config).toContain('PresharedKey = 123456789012345678901234567890123456789012=');
      expect(config).toContain('Endpoint = 54.210.120.45:51820');
      expect(config).toContain('AllowedIPs = 0.0.0.0/0, ::/0');
      expect(config).toContain('PersistentKeepalive = 25');
    });
  });
});
