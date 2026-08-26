import { V2RayService } from '../services/v2rayService';

describe('V2RayService Multi-Platform Unit Tests', () => {
  const sampleUuid = 'e0e854b4-4b53-488b-a78b-9fa7d1000001';
  const serverIp = '54.210.120.45';
  const bugHost = 'v.whatsapp.net';

  describe('UUID Generation', () => {
    it('should generate a valid v4 UUID', () => {
      const uuid = V2RayService.generateUuid();
      expect(uuid).toBeDefined();
      expect(uuid.length).toBe(36);
      expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    });
  });

  describe('Apple iOS Formats (vless:// & .npvt)', () => {
    it('should construct a valid VLESS URI for Streisand / V2Box / Shadowrocket', () => {
      const vlessUri = V2RayService.buildVlessUri({
        uuid: sampleUuid,
        serverAddress: serverIp,
        port: 443,
        wsPath: '/vpn-ws',
        sni: bugHost,
        profileName: 'Dialog-WhatsApp-VIP',
      });

      expect(vlessUri.startsWith('vless://')).toBe(true);
      expect(vlessUri).toContain(`${sampleUuid}@${serverIp}:443`);
      expect(vlessUri).toContain('type=ws');
      expect(vlessUri).toContain('security=tls');
      expect(vlessUri).toContain(`sni=${encodeURIComponent(bugHost)}`);
    });

    it('should generate valid NPV Tunnel base64 payload (.npvt)', () => {
      const npvtStr = V2RayService.buildNpvtConfig({
        uuid: sampleUuid,
        serverAddress: serverIp,
        port: 443,
        wsPath: '/vpn-ws',
        sni: bugHost,
        bugHost: bugHost,
        profileName: 'iOS-NPV-WhatsApp',
      });

      const decoded = JSON.parse(Buffer.from(npvtStr, 'base64').toString('utf-8'));
      expect(decoded.server).toBe(serverIp);
      expect(decoded.uuid).toBe(sampleUuid);
      expect(decoded.sni).toBe(bugHost);
    });
  });

  describe('Windows PC & Android Formats (.nm & .ehi)', () => {
    it('should generate valid Netmod Syna JSON config (.nm)', () => {
      const netmodStr = V2RayService.buildNetmodConfig({
        uuid: sampleUuid,
        serverAddress: serverIp,
        port: 443,
        wsPath: '/vpn-ws',
        sni: bugHost,
        bugHost: bugHost,
        profileName: 'Netmod-WhatsApp',
      });

      const parsed = JSON.parse(netmodStr);
      expect(parsed.protocol).toBe('vless');
      expect(parsed.server).toBe(serverIp);
      expect(parsed.port).toBe(443);
      expect(parsed.uuid).toBe(sampleUuid);
      expect(parsed.wsHost).toBe(bugHost);
    });

    it('should generate HTTP Injector SSL & WebSocket payload instructions (.ehi)', () => {
      const payload = V2RayService.buildHttpInjectorPayload({
        serverAddress: serverIp,
        port: 443,
        wsPath: '/vpn-ws',
        bugHost: bugHost,
        sni: bugHost,
      });

      expect(payload).toContain('Server Name Indication (SNI / Spoof Host): v.whatsapp.net');
      expect(payload).toContain('Host: v.whatsapp.net');
    });
  });

  describe('Cross-Platform (Clash YAML & Linux/macOS Xray JSON)', () => {
    it('should construct valid Clash Meta YAML config', () => {
      const clashYaml = V2RayService.buildClashYamlConfig({
        uuid: sampleUuid,
        serverAddress: serverIp,
        port: 443,
        wsPath: '/vpn-ws',
        sni: bugHost,
        bugHost: bugHost,
        profileName: 'Clash-WhatsApp',
      });

      expect(clashYaml).toContain('type: vless');
      expect(clashYaml).toContain(`server: ${serverIp}`);
      expect(clashYaml).toContain(`uuid: ${sampleUuid}`);
      expect(clashYaml).toContain(`servername: ${bugHost}`);
      expect(clashYaml).toContain('skip-cert-verify: true');
    });

    it('should construct valid Linux native Xray client config.json', () => {
      const jsonStr = V2RayService.buildLinuxXrayConfig({
        uuid: sampleUuid,
        serverAddress: serverIp,
        port: 443,
        wsPath: '/vpn-ws',
        sni: bugHost,
        bugHost: bugHost,
      });

      const parsed = JSON.parse(jsonStr);
      expect(parsed.inbounds[0].protocol).toBe('socks');
      expect(parsed.outbounds[0].protocol).toBe('vless');
      expect(parsed.outbounds[0].settings.vnext[0].address).toBe(serverIp);
      expect(parsed.outbounds[0].settings.vnext[0].users[0].id).toBe(sampleUuid);
    });
  });
});
