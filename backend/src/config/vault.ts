// ==============================================================================
// HashiCorp Vault Integration Client
// ==============================================================================
import vault, { client as VaultClient } from 'node-vault';
import { config } from './index';

class VaultService {
  private client: VaultClient;
  private isInitialized = false;

  constructor() {
    this.client = vault({
      apiVersion: 'v1',
      endpoint: config.vault.endpoint,
      token: config.vault.token,
    });
  }

  /**
   * Authenticate with Vault via AppRole if configured, or use Root/Service Token
   */
  public async initialize(): Promise<void> {
    if (!config.vault.enabled) {
      console.log('[Vault] Vault disabled via configuration. Using fallback local secrets.');
      return;
    }

    try {
      if (config.vault.roleId && config.vault.secretId) {
        console.log('[Vault] Logging in via AppRole credentials...');
        const result = await this.client.approleLogin({
          role_id: config.vault.roleId,
          secret_id: config.vault.secretId,
        });
        this.client.token = result.auth.client_token;
      }
      this.isInitialized = true;
      console.log('[Vault] Connected to HashiCorp Vault successfully.');
    } catch (err) {
      console.error('[Vault] Initialization failed:', err);
    }
  }

  /**
   * Fetch dynamic PostgreSQL database credentials from Vault
   */
  public async getDynamicDbCredentials(): Promise<{ username: string; password: string } | null> {
    if (!config.vault.enabled || !this.isInitialized) return null;
    try {
      const response = await this.client.read('database/creds/vpn-backend-role');
      return {
        username: response.data.username,
        password: response.data.password,
      };
    } catch (err) {
      console.error('[Vault] Failed to fetch dynamic DB credentials:', err);
      return null;
    }
  }

  /**
   * Securely store WireGuard private key or preshared key (PSK) in KV-v2
   */
  public async storePeerKey(peerId: string, privateKey: string, presharedKey?: string): Promise<string> {
    const path = `vpn/peers/${peerId}`;
    if (!config.vault.enabled) {
      return `local:kv/${path}`;
    }

    try {
      await this.client.write(`secret/data/${path}`, {
        data: {
          private_key: privateKey,
          preshared_key: presharedKey || null,
          created_at: new Date().toISOString(),
        },
      });
      return `secret/data/${path}`;
    } catch (err) {
      console.error(`[Vault] Error storing keys for peer ${peerId}:`, err);
      throw err;
    }
  }

  /**
   * Retrieve stored peer secrets
   */
  public async getPeerKey(peerId: string): Promise<{ privateKey: string; presharedKey?: string } | null> {
    if (!config.vault.enabled) return null;
    try {
      const response = await this.client.read(`secret/data/vpn/peers/${peerId}`);
      if (response && response.data && response.data.data) {
        return {
          privateKey: response.data.data.private_key,
          presharedKey: response.data.data.preshared_key,
        };
      }
      return null;
    } catch (err) {
      console.error(`[Vault] Error reading key for peer ${peerId}:`, err);
      return null;
    }
  }

  /**
   * Delete peer secret upon revocation / deletion
   */
  public async deletePeerKey(peerId: string): Promise<void> {
    if (!config.vault.enabled) return;
    try {
      await this.client.delete(`secret/metadata/vpn/peers/${peerId}`);
    } catch (err) {
      console.error(`[Vault] Error deleting keys for peer ${peerId}:`, err);
    }
  }
}

export const vaultService = new VaultService();
