// ==============================================================================
// Subscription Plans CRUD Controller
// Admin-only: list, create, update, soft-delete subscription data packages
// ==============================================================================
import { Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../config/database';

const PlanSchema = z.object({
  code: z
    .string()
    .min(2, 'Code must be at least 2 characters')
    .max(40, 'Code must be at most 40 characters')
    .regex(/^[A-Z0-9_]+$/, 'Code must be uppercase letters, numbers and underscores only'),
  name: z.string().min(2, 'Name must be at least 2 characters').max(80),
  description: z.string().max(255).optional(),
  price_cents: z
    .number({ invalid_type_error: 'Price must be a number' })
    .int('Price must be a whole number (in cents)')
    .min(0, 'Price cannot be negative'),
  currency: z.string().length(3, 'Currency must be a 3-letter code (e.g. LKR, USD)').default('LKR'),
  data_cap_bytes: z
    .number({ invalid_type_error: 'Data cap must be a number' })
    .int()
    .min(0, 'Data cap cannot be negative'),
  max_devices: z
    .number({ invalid_type_error: 'Max devices must be a number' })
    .int()
    .min(1, 'At least 1 device required')
    .max(50)
    .default(3),
  max_speed_mbps: z.number().int().min(1).max(10000).nullable().optional(),
  is_active: z.boolean().default(true),
});

export class PlansController {
  /**
   * List all subscription plans (active + inactive)
   */
  public static async listPlans(req: Request, res: Response): Promise<void> {
    try {
      const result = await db.query(`
        SELECT
          id, code, name, description,
          price_cents, currency,
          data_cap_bytes, max_devices, max_speed_mbps,
          is_active, created_at,
          (SELECT COUNT(*) FROM user_subscriptions us WHERE us.plan_id = sp.id AND us.status = 'ACTIVE') AS active_subscribers
        FROM subscription_plans sp
        ORDER BY price_cents ASC, created_at ASC
      `);
      res.json({ plans: result.rows, total: result.rowCount });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to list plans', message: err.message });
    }
  }

  /**
   * Create a new subscription plan
   */
  public static async createPlan(req: Request, res: Response): Promise<void> {
    try {
      const parsed = PlanSchema.parse(req.body);

      // Check code uniqueness
      const exists = await db.query(
        'SELECT id FROM subscription_plans WHERE code = $1',
        [parsed.code]
      );
      if (exists.rowCount && exists.rowCount > 0) {
        res.status(409).json({ error: `Plan code "${parsed.code}" already exists.`, field: 'code' });
        return;
      }

      const result = await db.query(
        `INSERT INTO subscription_plans
           (code, name, description, price_cents, currency, data_cap_bytes, max_devices, max_speed_mbps, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          parsed.code,
          parsed.name,
          parsed.description || null,
          parsed.price_cents,
          parsed.currency,
          parsed.data_cap_bytes,
          parsed.max_devices,
          parsed.max_speed_mbps ?? null,
          parsed.is_active,
        ]
      );

      res.status(201).json({ message: `Plan "${parsed.name}" created successfully`, plan: result.rows[0] });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          error: 'Validation error',
          details: err.errors.map(e => ({ field: e.path.join('.'), message: e.message })),
        });
        return;
      }
      res.status(500).json({ error: 'Failed to create plan', message: err.message });
    }
  }

  /**
   * Update an existing subscription plan
   */
  public static async updatePlan(req: Request, res: Response): Promise<void> {
    const { planId } = req.params;
    if (!planId || !/^[0-9a-f-]{36}$/.test(planId)) {
      res.status(400).json({ error: 'Invalid plan ID', field: 'planId' });
      return;
    }

    try {
      // Allow partial updates — merge with existing
      const existing = await db.query('SELECT * FROM subscription_plans WHERE id = $1', [planId]);
      if (!existing.rowCount || existing.rowCount === 0) {
        res.status(404).json({ error: 'Plan not found', field: 'planId' });
        return;
      }

      const current = existing.rows[0];
      const merged = {
        code: req.body.code ?? current.code,
        name: req.body.name ?? current.name,
        description: req.body.description ?? current.description,
        price_cents: req.body.price_cents !== undefined ? Number(req.body.price_cents) : current.price_cents,
        currency: req.body.currency ?? current.currency,
        data_cap_bytes: req.body.data_cap_bytes !== undefined ? Number(req.body.data_cap_bytes) : Number(current.data_cap_bytes),
        max_devices: req.body.max_devices !== undefined ? Number(req.body.max_devices) : current.max_devices,
        max_speed_mbps: req.body.max_speed_mbps !== undefined ? req.body.max_speed_mbps : current.max_speed_mbps,
        is_active: req.body.is_active !== undefined ? req.body.is_active : current.is_active,
      };

      const parsed = PlanSchema.parse(merged);

      // Check code uniqueness (excluding self)
      if (parsed.code !== current.code) {
        const codeExists = await db.query(
          'SELECT id FROM subscription_plans WHERE code = $1 AND id != $2',
          [parsed.code, planId]
        );
        if (codeExists.rowCount && codeExists.rowCount > 0) {
          res.status(409).json({ error: `Plan code "${parsed.code}" already in use.`, field: 'code' });
          return;
        }
      }

      const result = await db.query(
        `UPDATE subscription_plans SET
           code = $1, name = $2, description = $3,
           price_cents = $4, currency = $5,
           data_cap_bytes = $6, max_devices = $7,
           max_speed_mbps = $8, is_active = $9
         WHERE id = $10
         RETURNING *`,
        [
          parsed.code, parsed.name, parsed.description ?? null,
          parsed.price_cents, parsed.currency,
          parsed.data_cap_bytes, parsed.max_devices,
          parsed.max_speed_mbps ?? null, parsed.is_active,
          planId,
        ]
      );

      res.json({ message: `Plan "${parsed.name}" updated`, plan: result.rows[0] });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          error: 'Validation error',
          details: err.errors.map(e => ({ field: e.path.join('.'), message: e.message })),
        });
        return;
      }
      res.status(500).json({ error: 'Failed to update plan', message: err.message });
    }
  }

  /**
   * Soft-delete a plan (set is_active = false).
   * Hard-delete only if no active subscribers.
   */
  public static async deletePlan(req: Request, res: Response): Promise<void> {
    const { planId } = req.params;
    if (!planId || !/^[0-9a-f-]{36}$/.test(planId)) {
      res.status(400).json({ error: 'Invalid plan ID', field: 'planId' });
      return;
    }

    try {
      const existing = await db.query('SELECT * FROM subscription_plans WHERE id = $1', [planId]);
      if (!existing.rowCount || existing.rowCount === 0) {
        res.status(404).json({ error: 'Plan not found' });
        return;
      }

      const plan = existing.rows[0];

      // Count active subscribers
      const subsRes = await db.query(
        `SELECT COUNT(*) as count FROM user_subscriptions WHERE plan_id = $1 AND status = 'ACTIVE'`,
        [planId]
      );
      const activeCount = parseInt(subsRes.rows[0].count, 10);

      if (activeCount > 0) {
        // Soft delete — deactivate only, keep for history
        await db.query('UPDATE subscription_plans SET is_active = FALSE WHERE id = $1', [planId]);
        res.json({
          message: `Plan "${plan.name}" deactivated (${activeCount} active subscriber${activeCount !== 1 ? 's' : ''} retained on this plan). New signups disabled.`,
          action: 'deactivated',
          activeSubscribers: activeCount,
        });
      } else {
        // Hard delete — no active subscribers
        await db.query('DELETE FROM subscription_plans WHERE id = $1', [planId]);
        res.json({ message: `Plan "${plan.name}" permanently deleted.`, action: 'deleted' });
      }
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to delete plan', message: err.message });
    }
  }
}
