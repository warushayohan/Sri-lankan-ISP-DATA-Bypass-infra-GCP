// ==============================================================================
// PostgreSQL Database Connection Pool
// ==============================================================================
import { Pool, QueryResult, QueryResultRow } from 'pg';
import { config } from './index';

class Database {
  private pool: Pool;

  constructor() {
    this.pool = new Pool({
      host: config.db.host,
      port: config.db.port,
      database: config.db.database,
      user: config.db.user,
      password: config.db.password,
      max: config.db.max,
      idleTimeoutMillis: config.db.idleTimeoutMillis,
    });

    this.pool.on('error', (err) => {
      console.error('[PostgreSQL] Unexpected error on idle client:', err);
    });
  }

  public async query<T extends QueryResultRow = any>(
    text: string,
    params?: any[]
  ): Promise<QueryResult<T>> {
    const start = Date.now();
    try {
      const res = await this.pool.query<T>(text, params);
      const duration = Date.now() - start;
      if (config.env === 'development' && duration > 100) {
        console.log(`[PostgreSQL Query] (${duration}ms): ${text.slice(0, 80)}...`);
      }
      return res;
    } catch (error) {
      console.error('[PostgreSQL Query Error]:', { text, error });
      throw error;
    }
  }

  public async getClient() {
    return await this.pool.connect();
  }

  public async healthCheck(): Promise<boolean> {
    try {
      const res = await this.pool.query('SELECT 1');
      return (res.rowCount ?? 0) > 0;
    } catch (err) {
      console.error('[PostgreSQL] Health check failed:', err);
      return false;
    }
  }

  public async close(): Promise<void> {
    await this.pool.end();
  }
}

export const db = new Database();
