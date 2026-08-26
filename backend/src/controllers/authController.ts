// ==============================================================================
// Authentication & Subscription Controller
// ==============================================================================
import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { db } from '../config/database';
import { config } from '../config/index';
import { BandwidthService } from '../services/bandwidthService';
import { AuthRequest } from '../middleware/authMiddleware';
import { User, SubscriptionPlan, UserSubscription } from '../models/types';

const RegisterSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  fullName: z.string().min(2).optional(),
  planCode: z.string().default('TIER_100GB'), // Default to 100GB Pro
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

export class AuthController {
  public static async register(req: Request, res: Response): Promise<void> {
    try {
      const validated = RegisterSchema.parse(req.body);
      const { email, password, fullName, planCode } = validated;

      // Check if user already exists
      const existing = await db.query('SELECT id FROM users WHERE email = $1', [email]);
      if (existing.rowCount && existing.rowCount > 0) {
        res.status(409).json({ error: 'User with this email already exists' });
        return;
      }

      // Hash password
      const passwordHash = await bcrypt.hash(password, 12);

      // Fetch Plan
      const planRes = await db.query<SubscriptionPlan>(
        'SELECT * FROM subscription_plans WHERE code = $1 AND is_active = TRUE',
        [planCode]
      );
      if (planRes.rowCount === 0) {
        res.status(400).json({ error: `Invalid subscription plan: ${planCode}` });
        return;
      }
      const plan = planRes.rows[0];

      // Begin DB Transaction
      const client = await db.getClient();
      try {
        await client.query('BEGIN');

        // 1. Create User
        const userRes = await client.query<User>(
          `INSERT INTO users (email, password_hash, full_name, status)
           VALUES ($1, $2, $3, 'ACTIVE')
           RETURNING id, email, full_name, status, is_admin, created_at`,
          [email, passwordHash, fullName || null]
        );
        const newUser = userRes.rows[0];

        // 2. Create User Subscription
        const now = new Date();
        const cycleEnd = new Date(now);
        cycleEnd.setDate(cycleEnd.getDate() + 30);

        const subRes = await client.query<UserSubscription>(
          `INSERT INTO user_subscriptions (user_id, plan_id, status, billing_cycle_start, billing_cycle_end)
           VALUES ($1, $2, 'ACTIVE', $3, $4)
           RETURNING *`,
          [newUser.id, plan.id, now, cycleEnd]
        );

        // 3. Initialize bandwidth usage tracking row
        await client.query(
          `INSERT INTO bandwidth_cycle_usage (user_id, subscription_id, cycle_start, cycle_end)
           VALUES ($1, $2, $3, $4)`,
          [newUser.id, subRes.rows[0].id, now, cycleEnd]
        );

        await client.query('COMMIT');

        // Issue JWT Token
        const token = jwt.sign(
          { id: newUser.id, email: newUser.email, isAdmin: newUser.is_admin },
          config.jwt.secret,
          { expiresIn: '7d' }
        );

        res.status(201).json({
          message: 'Account created successfully',
          token,
          user: {
            id: newUser.id,
            email: newUser.email,
            fullName: newUser.full_name,
            plan: {
              name: plan.name,
              code: plan.code,
              dataCapBytes: plan.data_cap_bytes,
              maxDevices: plan.max_devices,
            },
          },
        });
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: 'Validation failed', details: err.errors });
        return;
      }
      res.status(500).json({ error: 'Failed to register user', message: err.message });
    }
  }

  public static async login(req: Request, res: Response): Promise<void> {
    try {
      const { email, password } = LoginSchema.parse(req.body);

      const userRes = await db.query<User>(
        'SELECT * FROM users WHERE email = $1',
        [email]
      );

      if (userRes.rowCount === 0) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }

      const user = userRes.rows[0];
      const match = await bcrypt.compare(password, user.password_hash);
      if (!match) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }

      const token = jwt.sign(
        { id: user.id, email: user.email, isAdmin: user.is_admin },
        config.jwt.secret,
        { expiresIn: '7d' }
      );

      res.json({
        token,
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          status: user.status,
        },
      });
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: 'Validation failed', details: err.errors });
        return;
      }
      res.status(500).json({ error: 'Login failed', message: err.message });
    }
  }

  public static async getProfile(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;

      const userRes = await db.query(
        `SELECT u.id, u.email, u.full_name, u.status, u.is_admin,
                sp.name AS plan_name, sp.code AS plan_code, sp.data_cap_bytes, sp.max_devices,
                us.billing_cycle_start, us.billing_cycle_end, us.status AS subscription_status
         FROM users u
         LEFT JOIN user_subscriptions us ON us.user_id = u.id AND us.status = 'ACTIVE'
         LEFT JOIN subscription_plans sp ON sp.id = us.plan_id
         WHERE u.id = $1`,
        [userId]
      );

      if (userRes.rowCount === 0) {
        res.status(404).json({ error: 'User not found' });
        return;
      }

      const usage = await BandwidthService.getUserUsageSummary(userId);

      res.json({
        user: userRes.rows[0],
        bandwidthUsage: usage,
      });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to retrieve profile', message: err.message });
    }
  }
}
