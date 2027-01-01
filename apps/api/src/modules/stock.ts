import { Router } from 'express';
import { z } from 'zod';
import { need, type User } from '../auth.js';
import { config } from '../config.js';
import { type Db, one, rows, type Row, tx } from '../db.js';
import { AppError, audit, conflict, id, notFound, Page, paged, text } from '../http.js';
import { notify } from './notify.js';

// ---- Rules that every part of the app uses ----

/** Buyers, finance and administrators work for all warehouses. The others see only their own. */
export function inMyWarehouse(user: User, params: unknown[], column: string): string {
  if (['buyer', 'finance', 'admin'].includes(user.role)) return 'TRUE';
  return `${column} IN (SELECT warehouse_id FROM user_warehouses WHERE user_id = $${params.push(user.id)})`;
}
export async function checkWarehouse(user: User, warehouseId: string) {
  const p: unknown[] = [warehouseId];
  if (!(await one(`SELECT 1 FROM warehouses w WHERE w.id = $1 AND ${inMyWarehouse(user, p, 'w.id')}`, p))) throw notFound('Warehouse'); // same answer for "missing" and "not yours"
}
export const Qty = z.number().positive().max(1_000_000_000).multipleOf(0.001, 'Use up to 3 decimals');

/** Pieces are whole. Metres, kilograms and litres may have decimals. */
export async function checkUnit(db: Db, itemId: string, qty: number | string) {
  const r = (await one('SELECT i.name, i.unit, round($2::numeric, u.decimals) = $2::numeric AS ok FROM items i JOIN units u ON u.code = i.unit WHERE i.id = $1', [itemId, String(qty)], db))!;
  if (!r.ok) throw new AppError(400, 'INVALID_INPUT', `${r.name} is counted in whole ${r.unit}`);
}

/**
 * Every change of stock or reservations locks the items first, always in the same order.
 * So two orders that want the same material wait for each other, and they never block each other for ever.
 * The order of all locks: work order, customer order or purchase order -> items -> stock.
 */
export const lockItems = (db: Db, itemIds: string[]) => db.query('SELECT 1 FROM items WHERE id = ANY($1) ORDER BY id FOR UPDATE', [itemIds]);

export type Target = { work_order_id: string } | { order_id: string };
const column = (t: Target) => ('work_order_id' in t ? (['work_order_id', t.work_order_id] as const) : (['order_id', t.order_id] as const));

/**
 * Keeps free, released stock for an order and returns how much was found.
 * The batch that expires first goes first, then the oldest. The caller has locked the item.
 */
export async function reserve(db: Db, target: Target, itemId: string, warehouseId: string, qty: string): Promise<string> {
  const [name, targetId] = column(target);
  const r = await one(
    `WITH free AS (
       SELECT s.batch_id, s.bin_id, s.qty - s.reserved AS free, sum(s.qty - s.reserved) OVER (ORDER BY b.expires_on NULLS LAST, b.created_at, b.code, s.bin_id) AS upto
       FROM stock s JOIN batches b ON b.id = s.batch_id
       WHERE s.item_id = $1 AND s.warehouse_id = $2 AND s.qty > s.reserved AND b.status = 'released' AND (b.expires_on IS NULL OR b.expires_on > today())),
     take AS (SELECT batch_id, bin_id, least(free, $3::numeric - (upto - free)) AS qty FROM free WHERE upto - free < $3::numeric),
     kept AS (UPDATE stock s SET reserved = s.reserved + t.qty FROM take t WHERE s.batch_id = t.batch_id AND s.bin_id = t.bin_id RETURNING 1),
     made AS (INSERT INTO reservations (${name}, item_id, batch_id, bin_id, qty) SELECT $4, $1, batch_id, bin_id, qty FROM take
       ON CONFLICT ((coalesce(work_order_id, order_id)), batch_id, bin_id) DO UPDATE SET qty = reservations.qty + EXCLUDED.qty RETURNING 1)
     SELECT coalesce(sum(qty), 0)::text AS found, (SELECT count(*) FROM kept), (SELECT count(*) FROM made) FROM take`, [itemId, warehouseId, qty, targetId], db);
  return r!.found;
}
/** Gives reserved stock back. The caller has locked the items. */
export async function unreserve(db: Db, where: Target | { batch_id: string }) {
  const [name, value] = 'batch_id' in where ? ['batch_id', where.batch_id] : column(where);
  await db.query(
    `WITH gone AS (DELETE FROM reservations WHERE ${name} = $1 RETURNING batch_id, bin_id, qty), sums AS (SELECT batch_id, bin_id, sum(qty) AS qty FROM gone GROUP BY 1, 2)
     UPDATE stock s SET reserved = s.reserved - g.qty FROM sums g WHERE s.batch_id = g.batch_id AND s.bin_id = g.bin_id`, [value]);
}
/** Takes reserved stock out of the bin: first the reservation, then the ledger line. The caller has locked the item. */
export async function useReserved(db: Db, r: Row, qty: string, reason: 'issue' | 'dispatch', actorId: string) {
  const all = (await one('SELECT qty = $2::numeric AS all FROM reservations WHERE id = $1', [r.id, qty], db))!.all;
  await db.query(all ? 'DELETE FROM reservations WHERE id = $1' : 'UPDATE reservations SET qty = qty - $2::numeric WHERE id = $1', all ? [r.id] : [r.id, qty]);
  await db.query('UPDATE stock SET reserved = reserved - $3::numeric WHERE batch_id = $1 AND bin_id = $2', [r.batch_id, r.bin_id, qty]);
  await post(db, { batch: r.batch_id, bin: r.bin_id, qty: `-${qty}`, reason, ref: r.work_order_id ?? r.order_id, actor: actorId });
}

type Movement = { batch: string; bin: string; qty: string; reason: 'receipt' | 'issue' | 'output' | 'move' | 'adjust' | 'dispatch'; ref: string; actor: string | null; at?: string };
/** Writes one ledger line. A trigger in the database changes the balance, and refuses less than zero. */
export async function post(db: Db, m: Movement) {
  await db.query(
    `INSERT INTO stock_ledger (item_id, batch_id, warehouse_id, bin_id, qty, reason, ref_id, actor_id, at)
     SELECT b.item_id, b.id, n.warehouse_id, n.id, $3, $4, $5, $6, coalesce($7::timestamptz, now()) FROM batches b, bins n WHERE b.id = $1 AND n.id = $2`, [m.batch, m.bin, m.qty, m.reason, m.ref, m.actor, m.at ?? null]);
}
export async function findBin(db: Db, binId: string, warehouseId: string) {
  if (!(await one('SELECT 1 FROM bins WHERE id = $1 AND warehouse_id = $2', [binId, warehouseId], db))) throw new AppError(400, 'INVALID_INPUT', 'Choose a bin of this warehouse');
}

// ---- Endpoints ----

export const Move = z.object({ batchId: id, fromBinId: id, toBinId: id, qty: Qty });
export const Adjust = z.object({ batchId: id, binId: id, counted: z.number().min(0).max(1_000_000_000).multipleOf(0.001, 'Use up to 3 decimals'), reason: text(300) });
export const AdjustDecision = z.object({ approve: z.boolean() });
const READ = need('buyer', 'warehouse', 'planner', 'quality', 'finance', 'admin');
const KEEPER = need('warehouse');

/** One stock row that this person may see. */
async function findStock(user: User, batchId: string, binId: string) {
  const p: unknown[] = [batchId, binId];
  const s = await one(`SELECT s.*, i.cost FROM stock s JOIN items i ON i.id = s.item_id WHERE s.batch_id = $1 AND s.bin_id = $2 AND ${inMyWarehouse(user, p, 's.warehouse_id')}`, p);
  if (!s) throw notFound('Stock');
  return s;
}
/** Writes an approved correction. The balance may not go below what is reserved. */
async function book(db: Db, a: Row, actorId: string) {
  const s = (await one('SELECT qty, reserved, qty + $3::numeric >= reserved AS ok FROM stock WHERE batch_id = $1 AND bin_id = $2', [a.batch_id, a.bin_id, a.qty], db))!;
  if (!s.ok) throw conflict(`${s.reserved} of this stock is reserved. Free it first.`);
  await post(db, { batch: a.batch_id, bin: a.bin_id, qty: a.qty, reason: 'adjust', ref: a.id, actor: actorId });
}

/** Text in a CSV file. A cell that starts like a formula gets a quote mark, so a spreadsheet does not run it. */
export const csv = (list: unknown[][]) => list.map((r) => r.map((v) => { const t = String(v ?? ''); const safe = /^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t) ? `'${t}` : t; return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; }).join(',')).join('\r\n') + '\r\n';

const LIST = `SELECT i.id, i.sku, i.name, i.kind, i.unit, i.safety_stock, w.id AS warehouse_id, w.code AS warehouse,
    sum(s.qty) FILTER (WHERE b.status = 'released') AS released, sum(s.reserved) AS reserved,
    coalesce(sum(s.qty - s.reserved) FILTER (WHERE b.status = 'released' AND (b.expires_on IS NULL OR b.expires_on > today())), 0) AS free,
    coalesce(sum(s.qty) FILTER (WHERE b.status = 'hold'), 0) AS hold, coalesce(sum(s.qty) FILTER (WHERE b.status = 'rejected'), 0) AS rejected, round(sum(s.qty * i.cost), 2) AS value
  FROM stock s JOIN batches b ON b.id = s.batch_id JOIN items i ON i.id = s.item_id JOIN warehouses w ON w.id = s.warehouse_id`;

export const stockRouter = Router()
  .get('/warehouses', READ, async (req, res) => {
    const p: unknown[] = [];
    res.json({ data: await rows(
      `SELECT w.id, w.code, w.name, t.name AS plant, (SELECT json_agg(json_build_object('id', b.id, 'code', b.code) ORDER BY b.code) FROM bins b WHERE b.warehouse_id = w.id) AS bins,
         (SELECT json_agg(json_build_object('id', l.id, 'name', l.name) ORDER BY l.name) FROM lines l WHERE l.warehouse_id = w.id) AS lines
       FROM warehouses w JOIN plants t ON t.id = w.plant_id WHERE ${inMyWarehouse(req.user, p, 'w.id')} ORDER BY w.code`, p) });
  })
  .get('/stock', READ, async (req, res) => {
    const f = Page.extend({ search: z.string().trim().max(100).default(''), warehouseId: id.optional(), kind: z.enum(['raw', 'part', 'finished']).optional() }).parse(req.query);
    const p: unknown[] = [`%${f.search.replace(/[\\%_]/g, '\\$&')}%`];
    const where = ['s.qty > 0', '(i.sku ILIKE $1 OR i.name ILIKE $1)', inMyWarehouse(req.user, p, 's.warehouse_id')];
    if (f.warehouseId) where.push(`s.warehouse_id = $${p.push(f.warehouseId)}`);
    if (f.kind) where.push(`i.kind = $${p.push(f.kind)}`);
    res.json(await paged(`${LIST} WHERE ${where.join(' AND ')} GROUP BY i.id, w.id`, p, 'sku, warehouse', f));
  })
  .get('/stock.csv', READ, async (req, res) => {
    const p: unknown[] = [];
    const list = await rows(
      `SELECT w.code AS warehouse, n.code AS bin, i.sku, i.name, b.code AS batch, b.status, b.expires_on, s.qty, s.reserved, i.unit FROM stock s JOIN batches b ON b.id = s.batch_id JOIN items i ON i.id = s.item_id
       JOIN bins n ON n.id = s.bin_id JOIN warehouses w ON w.id = s.warehouse_id WHERE s.qty > 0 AND ${inMyWarehouse(req.user, p, 's.warehouse_id')} ORDER BY 1, 3, 5, 2 LIMIT 50000`, p);
    const head = ['warehouse', 'bin', 'sku', 'name', 'batch', 'status', 'expires_on', 'qty', 'reserved', 'unit'];
    res.set({ 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="stock.csv"' }).send(csv([head, ...list.map((r) => head.map((h) => r[h]))]));
  })
  .get('/batches', READ, async (req, res) => {
    const f = Page.extend({ itemId: id.optional(), status: z.enum(['hold', 'released', 'rejected']).optional(), search: z.string().trim().max(50).default('') }).parse(req.query);
    const p: unknown[] = [`%${f.search.replace(/[\\%_]/g, '\\$&')}%`];
    const where = ['s.qty > 0', '(b.code ILIKE $1 OR b.supplier_lot ILIKE $1)', inMyWarehouse(req.user, p, 's.warehouse_id')];
    if (f.itemId) where.push(`b.item_id = $${p.push(f.itemId)}`);
    if (f.status) where.push(`b.status = $${p.push(f.status)}`);
    res.json(await paged(
      `SELECT b.id, b.code, b.status, b.expires_on, b.supplier_lot, b.created_at, i.sku, i.name, i.unit, n.id AS bin_id, n.code AS bin, s.warehouse_id, s.qty, s.reserved
       FROM stock s JOIN batches b ON b.id = s.batch_id JOIN items i ON i.id = b.item_id JOIN bins n ON n.id = s.bin_id WHERE ${where.join(' AND ')}`, p, 'created_at, code, bin', f));
  })
  .get('/batches/:id', READ, async (req, res) => {
    const batchId = id.parse(req.params.id);
    const p: unknown[] = [batchId];
    const b = await one(
      `SELECT b.*, i.sku, i.name, i.unit, r.code AS receipt, po.id AS purchase_id, po.code AS purchase, s.name AS supplier, w.code AS work_order FROM batches b JOIN items i ON i.id = b.item_id
       LEFT JOIN receipts r ON r.id = b.receipt_id LEFT JOIN purchase_orders po ON po.id = r.purchase_order_id LEFT JOIN suppliers s ON s.id = po.supplier_id LEFT JOIN work_orders w ON w.id = b.work_order_id
       WHERE b.id = $1 AND EXISTS (SELECT 1 FROM stock_ledger l WHERE l.batch_id = b.id AND ${inMyWarehouse(req.user, p, 'l.warehouse_id')})`, p);
    if (!b) throw notFound('Batch');
    const [places, ledger, kept, checks, from, into, customers] = await Promise.all([
      rows('SELECT s.bin_id, n.code AS bin, s.warehouse_id, s.qty, s.reserved FROM stock s JOIN bins n ON n.id = s.bin_id WHERE s.batch_id = $1 AND s.qty > 0 ORDER BY n.code', [batchId]),
      rows(`SELECT l.id, l.qty, l.reason, l.at, n.code AS bin, u.name AS actor, coalesce(w.code, o.code, r.code, a.code) AS ref FROM stock_ledger l JOIN bins n ON n.id = l.bin_id LEFT JOIN users u ON u.id = l.actor_id
            LEFT JOIN work_orders w ON w.id = l.ref_id LEFT JOIN orders o ON o.id = l.ref_id LEFT JOIN receipts r ON r.id = l.ref_id LEFT JOIN adjustments a ON a.id = l.ref_id WHERE l.batch_id = $1 ORDER BY l.id DESC LIMIT 200`, [batchId]),
      rows('SELECT coalesce(w.code, o.code) AS code, v.work_order_id, v.order_id, v.qty FROM reservations v LEFT JOIN work_orders w ON w.id = v.work_order_id LEFT JOIN orders o ON o.id = v.order_id WHERE v.batch_id = $1', [batchId]),
      rows('SELECT q.id, q.code, q.why, q.status, q.decided_at FROM inspections q WHERE q.batch_id = $1 ORDER BY q.created_at', [batchId]),
      trace(batchId, 'back'), trace(batchId, 'forward'),
      rows(
        `WITH RECURSIVE made AS (SELECT $1::uuid AS batch_id UNION SELECT x.id FROM made m JOIN stock_ledger l ON l.batch_id = m.batch_id AND l.reason = 'issue' JOIN batches x ON x.work_order_id = l.ref_id)
         SELECT o.id, o.code, o.customer, b.code AS batch, -sum(l.qty) AS qty, o.sent_at FROM made m JOIN stock_ledger l ON l.batch_id = m.batch_id AND l.reason = 'dispatch' JOIN orders o ON o.id = l.ref_id JOIN batches b ON b.id = m.batch_id GROUP BY o.id, b.code ORDER BY o.sent_at`, [batchId]),
    ]);
    res.json({ ...b, places, ledger, kept, checks, from, into, customers });
  })
  /** What a code on a label means. Used by hand scanners, the camera and typing. */
  .get('/scan/:code', READ, async (req, res) => {
    const code = text(60).parse(req.params.code).toUpperCase();
    const p: unknown[] = [code];
    const mine = inMyWarehouse(req.user, p, 'x.warehouse_id');
    const found = await one(
      `SELECT * FROM (
         SELECT 'batch' AS type, b.id, b.code, s.warehouse_id FROM batches b JOIN stock_ledger s ON s.batch_id = b.id WHERE b.code = $1
         UNION ALL SELECT 'bin', id, code, warehouse_id FROM bins WHERE code = $1
         UNION ALL SELECT 'work_order', id, code, warehouse_id FROM work_orders WHERE code = $1
         UNION ALL SELECT 'purchase_order', id, code, warehouse_id FROM purchase_orders WHERE code = $1
         UNION ALL SELECT 'order', id, code, warehouse_id FROM orders WHERE code = $1) x WHERE ${mine} LIMIT 1`, p);
    if (!found) throw notFound('This code');
    const inside = found.type === 'bin' ? await rows('SELECT b.id, b.code, b.status, i.name, i.unit, s.qty, s.reserved FROM stock s JOIN batches b ON b.id = s.batch_id JOIN items i ON i.id = b.item_id WHERE s.bin_id = $1 AND s.qty > 0 ORDER BY b.code LIMIT 200', [found.id]) : undefined;
    res.json({ type: found.type, id: found.id, code: found.code, inside });
  })
  .post('/stock/move', KEEPER, async (req, res) => {
    const b = Move.parse(req.body);
    const s = await findStock(req.user, b.batchId, b.fromBinId);
    if (b.fromBinId === b.toBinId) throw new AppError(400, 'INVALID_INPUT', 'Choose another bin');
    await tx(async (db) => {
      await findBin(db, b.toBinId, s.warehouse_id);
      await checkUnit(db, s.item_id, b.qty);
      await lockItems(db, [s.item_id]);
      const now = (await one('SELECT qty - reserved >= $3::numeric AS ok, qty - reserved AS free FROM stock WHERE batch_id = $1 AND bin_id = $2', [b.batchId, b.fromBinId, String(b.qty)], db))!;
      if (!now.ok) throw conflict(`Only ${now.free} can be moved. The rest is reserved.`);
      for (const [bin, qty] of [[b.fromBinId, `-${b.qty}`], [b.toBinId, String(b.qty)]] as const) await post(db, { batch: b.batchId, bin, qty, reason: 'move', ref: b.batchId, actor: req.user.id });
    });
    res.json({ ok: true });
  })
  /** The person counts what is really there. The server works out the difference. */
  .post('/stock/adjust', KEEPER, async (req, res) => {
    const b = Adjust.parse(req.body);
    const s = await findStock(req.user, b.batchId, b.binId);
    res.status(201).json(await tx(async (db) => {
      await checkUnit(db, s.item_id, b.counted);
      await lockItems(db, [s.item_id]);
      const d = (await one('SELECT $3::numeric - qty AS qty, round(abs($3::numeric - qty) * $4::numeric, 2) AS value FROM stock WHERE batch_id = $1 AND bin_id = $2', [b.batchId, b.binId, String(b.counted), s.cost], db))!;
      if (Number(d.qty) === 0) throw conflict('The count is the same as the stock');
      const small = Number(d.value) <= config.ADJUST_LIMIT;
      const a = (await one('INSERT INTO adjustments (batch_id, bin_id, qty, value, reason, status, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [b.batchId, b.binId, d.qty, d.value, b.reason, small ? 'booked' : 'waiting', req.user.id], db))!;
      if (small) await book(db, a, req.user.id);
      else for (const f of await rows(`SELECT id FROM users WHERE role = 'finance' AND active`, [], db)) await notify(db, f.id, `${a.code}: a stock correction of INR ${a.value} needs your yes.`, `adjust:${a.id}:${f.id}`);
      await audit(req, 'stock.adjust', a.id, { code: a.code, qty: a.qty, value: a.value, reason: b.reason, status: a.status }, db);
      return a;
    }));
  })
  .get('/adjustments', need('warehouse', 'finance', 'admin'), async (req, res) => {
    const f = Page.extend({ status: z.enum(['waiting', 'booked', 'refused']).optional() }).parse(req.query);
    const p: unknown[] = [];
    const where = [inMyWarehouse(req.user, p, 'n.warehouse_id')];
    if (f.status) where.push(`a.status = $${p.push(f.status)}`);
    res.json(await paged(
      `SELECT a.id, a.code, a.qty, a.value, a.reason, a.status, a.created_at, b.id AS batch_id, b.code AS batch, i.name, i.unit, n.code AS bin, r.name AS requested_by, d.name AS decided_by FROM adjustments a JOIN batches b ON b.id = a.batch_id
       JOIN items i ON i.id = b.item_id JOIN bins n ON n.id = a.bin_id LEFT JOIN users r ON r.id = a.requested_by LEFT JOIN users d ON d.id = a.decided_by WHERE ${where.join(' AND ')}`, p, `status = 'waiting' DESC, created_at DESC`, f));
  })
  .post('/adjustments/:id/decision', need('finance'), async (req, res) => {
    const { approve } = AdjustDecision.parse(req.body);
    const adjustmentId = id.parse(req.params.id);
    await tx(async (db) => {
      const a = await one(`UPDATE adjustments SET status = $2, decided_by = $3 WHERE id = $1 AND status = 'waiting' RETURNING *`, [adjustmentId, approve ? 'booked' : 'refused', req.user.id], db);
      if (!a) throw conflict('This correction was already decided');
      if (approve) {
        await lockItems(db, [(await one('SELECT item_id FROM batches WHERE id = $1', [a.batch_id], db))!.item_id]);
        await book(db, a, req.user.id);
      }
      await notify(db, a.requested_by, `${a.code} was ${approve ? 'accepted' : 'refused'}.`, `adjusted:${a.id}`);
      await audit(req, approve ? 'stock.adjust_yes' : 'stock.adjust_no', a.id, { code: a.code, qty: a.qty, value: a.value }, db);
    });
    res.json({ ok: true });
  })
  /** Compares the balances with the ledger and the reservations. Both lists should be empty. */
  .get('/admin/stock-check', need('admin', 'finance'), async (_req, res) => { res.json(await stockCheck()); });

export async function stockCheck() {
  const [balance, reserved, [count]] = await Promise.all([
    rows(`SELECT b.code AS batch, n.code AS bin, s.qty AS balance, coalesce(l.qty, 0) AS ledger FROM stock s JOIN batches b ON b.id = s.batch_id JOIN bins n ON n.id = s.bin_id
          LEFT JOIN (SELECT batch_id, bin_id, sum(qty) AS qty FROM stock_ledger GROUP BY 1, 2) l ON l.batch_id = s.batch_id AND l.bin_id = s.bin_id WHERE s.qty <> coalesce(l.qty, 0) LIMIT 100`),
    rows(`SELECT b.code AS batch, n.code AS bin, s.reserved, coalesce(v.qty, 0) AS orders FROM stock s JOIN batches b ON b.id = s.batch_id JOIN bins n ON n.id = s.bin_id
          LEFT JOIN (SELECT batch_id, bin_id, sum(qty) AS qty FROM reservations GROUP BY 1, 2) v ON v.batch_id = s.batch_id AND v.bin_id = s.bin_id WHERE s.reserved <> coalesce(v.qty, 0) LIMIT 100`),
    rows('SELECT count(*)::int AS lines FROM stock_ledger'),
  ]);
  return { balance, reserved, lines: count!.lines as number };
}

/** All batches that went into this one (back), or that were made from it (forward), through every level. */
const trace = (batchId: string, way: 'back' | 'forward') => rows(
  way === 'back'
    ? `WITH RECURSIVE t AS (SELECT id AS batch_id, 0 AS level FROM batches WHERE id = $1
         UNION SELECT l.batch_id, t.level + 1 FROM t JOIN batches b ON b.id = t.batch_id JOIN stock_ledger l ON l.ref_id = b.work_order_id AND l.reason = 'issue' WHERE t.level < 20)
       SELECT DISTINCT ON (b.id) t.level, b.id, b.code, b.supplier_lot, i.sku, i.name, s.name AS supplier, w.code AS work_order FROM t JOIN batches b ON b.id = t.batch_id JOIN items i ON i.id = b.item_id
         LEFT JOIN receipts r ON r.id = b.receipt_id LEFT JOIN purchase_orders p ON p.id = r.purchase_order_id LEFT JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN work_orders w ON w.id = b.work_order_id WHERE t.level > 0 ORDER BY b.id, t.level`
    : `WITH RECURSIVE t AS (SELECT id AS batch_id, 0 AS level FROM batches WHERE id = $1
         UNION SELECT b.id, t.level + 1 FROM t JOIN stock_ledger l ON l.batch_id = t.batch_id AND l.reason = 'issue' JOIN batches b ON b.work_order_id = l.ref_id WHERE t.level < 20)
       SELECT DISTINCT ON (b.id) t.level, b.id, b.code, b.status, i.sku, i.name, w.code AS work_order FROM t JOIN batches b ON b.id = t.batch_id JOIN items i ON i.id = b.item_id JOIN work_orders w ON w.id = b.work_order_id WHERE t.level > 0 ORDER BY b.id, t.level`, [batchId]);
