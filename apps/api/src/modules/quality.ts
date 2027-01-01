import { Router } from 'express';
import { z } from 'zod';
import { need, type User } from '../auth.js';
import { one, rows, type Row, tx } from '../db.js';
import { AppError, audit, conflict, id, notFound, Page, paged, text } from '../http.js';
import { notify } from './notify.js';
import { inMyWarehouse, lockItems, unreserve } from './stock.js';

export const Result = z.object({ values: z.array(z.object({ checkId: id, value: z.number().min(-1e9).max(1e9).multipleOf(0.001, 'Use up to 3 decimals') })).max(50), looksGood: z.boolean(), note: z.string().trim().max(500).optional() }).refine((v) => v.looksGood || v.note, { path: ['note'], message: 'Say what is wrong' });
export const Hold = z.object({ reason: text(300) });

const mine = (user: User, p: unknown[]) => `EXISTS (SELECT 1 FROM stock_ledger l WHERE l.batch_id = b.id AND ${inMyWarehouse(user, p, 'l.warehouse_id')})`;
const SELECT = `SELECT q.id, q.code, q.why, q.status, q.note, q.created_at, q.decided_at, b.id AS batch_id, b.code AS batch, b.item_id, b.supplier_lot, b.status AS batch_status, i.sku, i.name, i.unit, u.name AS decided_by,
    (SELECT coalesce(sum(s.qty), 0) FROM stock s WHERE s.batch_id = b.id) AS qty FROM inspections q JOIN batches b ON b.id = q.batch_id JOIN items i ON i.id = b.item_id LEFT JOIN users u ON u.id = q.decided_by`;
async function find(user: User, inspectionId: unknown): Promise<Row> {
  const p: unknown[] = [id.parse(inspectionId)];
  const q = await one(`${SELECT} WHERE q.id = $1 AND ${mine(user, p)}`, p);
  if (!q) throw notFound('Inspection');
  return q;
}
const READ = need('quality', 'warehouse', 'planner', 'buyer', 'finance', 'admin');

export const qualityRouter = Router()
  .get('/inspections', READ, async (req, res) => {
    const f = Page.extend({ status: z.enum(['open', 'passed', 'failed']).optional() }).parse(req.query);
    const p: unknown[] = [];
    const where = [mine(req.user, p)];
    if (f.status) where.push(`q.status = $${p.push(f.status)}`);
    res.json(await paged(`${SELECT} WHERE ${where.join(' AND ')}`, p, `status = 'open' DESC, CASE WHEN status = 'open' THEN created_at END, decided_at DESC`, f));
  })
  .get('/inspections/:id', READ, async (req, res) => {
    const q = await find(req.user, req.params.id);
    const [checks, results] = await Promise.all([
      rows('SELECT id, name, unit, min, max FROM item_checks WHERE item_id = $1 ORDER BY name', [q.item_id]),
      rows('SELECT name, unit, min, max, value, ok FROM inspection_results WHERE inspection_id = $1 ORDER BY name', [q.id]),
    ]);
    res.json({ ...q, checks, results });
  })
  /** The inspector types what was measured. The server decides if the numbers are fine. */
  .post('/inspections/:id/result', need('quality'), async (req, res) => {
    const b = Result.parse(req.body);
    const seen = await find(req.user, req.params.id);
    await tx(async (db) => {
      await lockItems(db, [seen.item_id]);
      const q = (await one('SELECT * FROM inspections WHERE id = $1 FOR UPDATE', [seen.id], db))!;
      if (q.status !== 'open') throw conflict('This inspection is already finished');
      const checks = await rows('SELECT * FROM item_checks WHERE item_id = $1', [seen.item_id], db);
      const given = new Map(b.values.map((v) => [v.checkId, v.value]));
      const forgot = checks.filter((c) => !given.has(c.id));
      if (forgot.length) throw new AppError(400, 'INVALID_INPUT', `Please measure: ${forgot.map((c) => c.name).join(', ')}`);
      let ok = b.looksGood;
      for (const c of checks) {
        const r = (await one(`INSERT INTO inspection_results (inspection_id, name, unit, min, max, value, ok) VALUES ($1,$2,$3,$4,$5,$6, coalesce($6::numeric >= $4::numeric, true) AND coalesce($6::numeric <= $5::numeric, true)) RETURNING ok`, [q.id, c.name, c.unit, c.min, c.max, given.get(c.id)], db))!;
        ok &&= r.ok;
      }
      await db.query('UPDATE inspections SET status = $2, note = $3, decided_by = $4, decided_at = now() WHERE id = $1', [q.id, ok ? 'passed' : 'failed', b.note ?? null, req.user.id]);
      await db.query('UPDATE batches SET status = $2 WHERE id = $1', [q.batch_id, ok ? 'released' : 'rejected']);
      if (!ok) for (const u of await rows(`SELECT id FROM users WHERE role IN ('buyer','planner') AND active`, [], db)) await notify(db, u.id, `${seen.batch} (${seen.name}) failed the quality check.`, `qc:${q.id}:${u.id}`);
      await audit(req, ok ? 'quality.pass' : 'quality.fail', q.batch_id, { code: q.code, batch: seen.batch }, db);
    });
    res.json(await find(req.user, seen.id));
  })
  /**
   * Stops a batch that was released before. Quality always wins: reservations are taken away,
   * packed customer orders go back to open, and planners get a message.
   */
  .post('/batches/:id/hold', need('quality'), async (req, res) => {
    const { reason } = Hold.parse(req.body);
    const p: unknown[] = [id.parse(req.params.id)];
    const b = await one(`SELECT b.*, i.name FROM batches b JOIN items i ON i.id = b.item_id WHERE b.id = $1 AND ${mine(req.user, p)}`, p);
    if (!b) throw notFound('Batch');
    const out = await tx(async (db) => {
      // Customer orders are locked before items, like everywhere else.
      const packed = (await rows('SELECT o.id FROM orders o WHERE o.id IN (SELECT order_id FROM reservations WHERE batch_id = $1) ORDER BY o.id FOR UPDATE', [b.id], db)).map((o) => o.id);
      const items = (await rows('SELECT DISTINCT item_id FROM order_lines WHERE order_id = ANY($1)', [packed], db)).map((l) => l.item_id);
      await lockItems(db, [b.item_id, ...items]);
      const kept = await rows('SELECT r.order_id, w.code FROM reservations r LEFT JOIN work_orders w ON w.id = r.work_order_id WHERE r.batch_id = $1', [b.id], db);
      if (kept.some((k) => k.order_id && !packed.includes(k.order_id))) throw conflict('An order was packed a moment ago. Please try again.');
      const now = await one(`UPDATE batches SET status = 'hold' WHERE id = $1 AND status = 'released' RETURNING id`, [b.id], db);
      if (!now) throw conflict('Only a released batch can be stopped');
      await unreserve(db, { batch_id: b.id });
      for (const o of packed) { await unreserve(db, { order_id: o }); await db.query(`UPDATE orders SET status = 'open' WHERE id = $1`, [o]); }
      const q = (await one('INSERT INTO inspections (batch_id, why) VALUES ($1,$2) RETURNING id, code', [b.id, reason], db))!;
      const work = [...new Set(kept.map((k) => k.code).filter(Boolean))];
      for (const u of await rows(`SELECT id FROM users WHERE role = 'planner' AND active`, [], db)) await notify(db, u.id, `${b.code} (${b.name}) was stopped: ${reason}.${work.length ? ` Material is missing in ${work.join(', ')}.` : ''}`, `hold:${q.id}:${u.id}`);
      await audit(req, 'quality.hold', b.id, { batch: b.code, reason, work, orders: packed.length }, db);
      return { inspectionId: q.id, work, orders: packed.length };
    });
    res.status(201).json(out);
  });
