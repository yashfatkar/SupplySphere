import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { need } from '../auth.js';
import { one, tx } from '../db.js';
import { audit, conflict, id, notFound, Page, paged, text } from '../http.js';

export const NewStaff = z.object({ name: text(100), email: z.email().toLowerCase(), password: z.string().min(8, 'Use at least 8 characters').max(72), role: z.enum(['buyer', 'supplier', 'warehouse', 'planner', 'quality', 'finance', 'admin']),
  supplierId: id.optional(), warehouseIds: z.array(id).max(50).default([]), approvalLimit: z.number().min(0).max(1_000_000_000).default(0),
}).refine((v) => (v.role === 'supplier') === !!v.supplierId, { path: ['supplierId'], message: 'Choose the company for a supplier account' });
export const Active = z.object({ active: z.boolean() });

export const peopleRouter = Router()
  .get('/admin/users', need('admin'), async (req, res) => { res.json(await paged(`SELECT u.id, u.name, u.email, u.role, u.active, u.approval_limit, u.created_at, s.name AS supplier,
      (SELECT string_agg(w.code, ', ' ORDER BY w.code) FROM user_warehouses x JOIN warehouses w ON w.id = x.warehouse_id WHERE x.user_id = u.id) AS warehouses FROM users u LEFT JOIN suppliers s ON s.id = u.supplier_id`, [], 'role, name', Page.parse(req.query))); })
  .post('/admin/users', need('admin'), async (req, res) => {
    const b = NewStaff.parse(req.body);
    const hash = await bcrypt.hash(b.password, 10);
    const u = await tx(async (db) => {
      const made = await one('INSERT INTO users (name, email, password_hash, role, supplier_id, approval_limit) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (email) DO NOTHING RETURNING id, name, role', [b.name, b.email, hash, b.role, b.supplierId ?? null, b.approvalLimit], db);
      if (!made) throw conflict('This email is already used');
      for (const w of b.warehouseIds) await db.query('INSERT INTO user_warehouses VALUES ($1,$2)', [made.id, w]);
      await audit(req, 'user.create', made.id, { role: b.role, approvalLimit: b.approvalLimit }, db);
      return made;
    });
    res.status(201).json(u);
  })
  .patch('/admin/users/:id', need('admin'), async (req, res) => {
    const { active } = Active.parse(req.body);
    const userId = id.parse(req.params.id);
    if (userId === req.user.id) throw conflict('You cannot block your own account');
    res.json(await tx(async (db) => {
      const found = await one('UPDATE users SET active = $2 WHERE id = $1 RETURNING id, active', [userId, active], db);
      if (!found) throw notFound('User');
      if (!active) await db.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
      await audit(req, active ? 'user.unblock' : 'user.block', userId, {}, db);
      return found;
    }));
  })
  .get('/admin/audit', need('admin'), async (req, res) => {
    const f = Page.extend({ search: z.string().trim().max(100).default('') }).parse(req.query);
    res.json(await paged(
      `SELECT a.id, a.action, a.entity_id, a.data, a.at, a.request_id, u.name AS actor, u.role AS actor_role FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.action ILIKE $1 OR u.name ILIKE $1 OR a.entity_id = $2`, [`%${f.search.replace(/[\\%_]/g, '\\$&')}%`, f.search], 'id DESC', f));
  });
