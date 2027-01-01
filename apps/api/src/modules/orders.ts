import { randomUUID } from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { need, type User } from '../auth.js';
import { config } from '../config.js';
import { signatureOk } from '../crypto.js';
import { type Db, one, rows, type Row, tx } from '../db.js';
import { AppError, audit, conflict, id, notFound, Page, paged, text } from '../http.js';
import { addJob } from './jobs.js';
import { notify } from './notify.js';
import { checkWarehouse, inMyWarehouse, lockItems, Qty, reserve, unreserve, useReserved } from './stock.js';

export const NewOrder = z.object({ customer: text(120), reference: text(60), address: text(300), warehouseId: id, dueOn: z.iso.date(), lines: z.array(z.object({ itemId: id, qty: Qty })).min(1).max(100) });
export const CarrierEvent = z.object({ eventId: z.string().min(8).max(100), tracking: z.string().max(60), status: z.enum(['delivered', 'on_the_way']) });

const SELECT = `SELECT o.*, w.code AS warehouse, o.status IN ('open','packed') AND o.due_on < today() AS late,
    (SELECT string_agg(l.qty::float8 || ' x ' || i.name, ', ' ORDER BY i.sku) FROM order_lines l JOIN items i ON i.id = l.item_id WHERE l.order_id = o.id) AS summary FROM orders o JOIN warehouses w ON w.id = o.warehouse_id`;
async function find(user: User, orderId: unknown): Promise<Row> {
  const p: unknown[] = [id.parse(orderId)];
  const o = await one(`${SELECT} WHERE o.id = $1 AND ${inMyWarehouse(user, p, 'o.warehouse_id')}`, p);
  if (!o) throw notFound('Customer order');
  return o;
}
const lock = async (db: Db, orderId: string) => (await one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId], db))!;
const itemsOf = async (db: Db, orderId: string) => rows('SELECT l.item_id, l.qty, i.name, i.unit FROM order_lines l JOIN items i ON i.id = l.item_id WHERE l.order_id = $1 ORDER BY l.item_id', [orderId], db);

/** Books a parcel with the sample carrier. The carrier knows an order by its id, so a second try gives the same parcel. */
export async function bookCarrier(orderId: string) {
  if (config.CARRIER_FAIL) throw new Error('The carrier is not answering');
  const made = (await one(`INSERT INTO sandbox_shipments (order_id, tracking) VALUES ($1,$2) ON CONFLICT (order_id) DO UPDATE SET order_id = EXCLUDED.order_id RETURNING tracking`, [orderId, `TRK${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`]))!;
  await rows('UPDATE orders SET tracking = $2 WHERE id = $1', [orderId, made.tracking]);
}

async function carrierEvent(e: z.infer<typeof CarrierEvent>) {
  return tx(async (db) => {
    if (!(await db.query('INSERT INTO webhook_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING', [e.eventId])).rowCount) return 'duplicate';
    const o = await one('SELECT * FROM orders WHERE tracking = $1 FOR UPDATE', [e.tracking], db);
    if (!o) throw notFound('Parcel');
    if (e.status !== 'delivered') return 'done';
    if (o.status === 'delivered') return 'duplicate';
    if (o.status !== 'sent') throw conflict('This parcel was not sent yet');
    await db.query(`UPDATE orders SET status = 'delivered', delivered_at = now() WHERE id = $1`, [o.id]);
    if (o.created_by) await notify(db, o.created_by, `${o.code} was delivered to ${o.customer}.`, `delivered:${o.id}`);
    return 'done';
  });
}

/** Reads CSV text with quotes. Returns one list for each line. */
export function readCsv(raw: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (quoted) { if (c !== '"') cell += c; else if (raw[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { out.push([...row, cell]); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) out.push([...row, cell]);
  return out.filter((r) => r.some((v) => v.trim()));
}
const HEAD = ['customer', 'reference', 'address', 'sku', 'qty', 'due_on'];
const CsvRow = z.object({ customer: text(120), reference: text(60), address: text(300), sku: text(30), qty: z.string().trim().regex(/^\d+(\.\d{1,3})?$/, 'is not a number').transform(Number).pipe(z.number().positive().max(1e9)), due_on: z.iso.date('must look like 2027-01-31') });
const LOOK = need('planner', 'warehouse', 'quality', 'buyer', 'finance', 'admin');

async function insertOrder(db: Db, b: z.infer<typeof NewOrder>, userId: string): Promise<Row | undefined> {
  const o = await one('INSERT INTO orders (customer, reference, address, warehouse_id, due_on, created_by) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (customer, reference) DO NOTHING RETURNING id, code', [b.customer, b.reference, b.address, b.warehouseId, b.dueOn, userId], db);
  if (o) for (const l of b.lines) await db.query('INSERT INTO order_lines VALUES ($1,$2,$3)', [o.id, l.itemId, l.qty]);
  return o;
}

export const ordersRouter = Router()
  .get('/orders', LOOK, async (req, res) => {
    const f = Page.extend({ status: z.enum(['open', 'packed', 'sent', 'delivered', 'cancelled', 'active']).optional() }).parse(req.query);
    const p: unknown[] = [];
    const where = [inMyWarehouse(req.user, p, 'o.warehouse_id')];
    if (f.status === 'active') where.push(`o.status IN ('open','packed')`);
    else if (f.status) where.push(`o.status = $${p.push(f.status)}`);
    res.json(await paged(`${SELECT} WHERE ${where.join(' AND ')}`, p, `status IN ('sent','delivered','cancelled'), CASE WHEN status IN ('open','packed') THEN due_on END, due_on DESC, code`, f));
  })
  .post('/orders', need('planner'), async (req, res) => {
    const b = NewOrder.parse(req.body);
    await checkWarehouse(req.user, b.warehouseId);
    const ids = b.lines.map((l) => l.itemId);
    if (new Set(ids).size !== ids.length) throw new AppError(400, 'INVALID_INPUT', 'Each item can be there only once');
    const good = await rows(`SELECT i.id FROM items i JOIN units u ON u.code = i.unit JOIN unnest($1::uuid[], $2::numeric[]) x(id, qty) ON x.id = i.id WHERE i.kind = 'finished' AND i.active AND round(x.qty, u.decimals) = x.qty`, [ids, b.lines.map((l) => String(l.qty))]);
    if (good.length !== ids.length) throw new AppError(400, 'INVALID_INPUT', 'Use finished goods, and whole numbers for pieces');
    const made = await tx(async (db) => {
      const o = await insertOrder(db, b, req.user.id);
      if (!o) throw conflict('This customer already has an order with this reference');
      await audit(req, 'order.create', o.id, { code: o.code }, db);
      return o.id as string;
    });
    res.status(201).json(await find(req.user, made));
  })
  /** One file with many orders. If one line is wrong, nothing is saved and every problem is listed. */
  .post('/orders/import', need('planner'), express.text({ type: () => true, limit: '512kb' }), async (req, res) => {
    const { warehouseId } = z.object({ warehouseId: id }).parse(req.query);
    await checkWarehouse(req.user, warehouseId);
    const [head, ...lines] = readCsv(typeof req.body === 'string' ? req.body.replace(/^\uFEFF/, '') : '');
    if (head?.map((h) => h.trim().toLowerCase()).join() !== HEAD.join()) throw new AppError(400, 'INVALID_FILE', `The first line must be: ${HEAD.join(',')}`);
    if (!lines.length || lines.length > 2000) throw new AppError(400, 'INVALID_FILE', 'The file needs 1 to 2000 lines');
    const items = new Map((await rows(`SELECT i.id, i.sku, u.decimals FROM items i JOIN units u ON u.code = i.unit WHERE i.kind = 'finished' AND i.active`)).map((i) => [i.sku, i]));
    const problems: { line: number; message: string }[] = [];
    const orders = new Map<string, z.infer<typeof NewOrder>>();
    lines.forEach((cells, n) => {
      const line = n + 2;
      const r = CsvRow.safeParse(Object.fromEntries(HEAD.map((h, i) => [h, cells[i] ?? ''])));
      if (cells.length !== HEAD.length) return void problems.push({ line, message: `has ${cells.length} columns instead of ${HEAD.length}` });
      if (!r.success) return void problems.push({ line, message: r.error.issues.map((i) => `${String(i.path[0])}: ${i.message}`).join('; ') });
      const item = items.get(r.data.sku.toUpperCase());
      if (!item) return void problems.push({ line, message: `sku: ${r.data.sku} is not one of our finished goods` });
      if (item.decimals === 0 && !Number.isInteger(r.data.qty)) return void problems.push({ line, message: 'qty: pieces must be whole' });
      const key = JSON.stringify([r.data.customer, r.data.reference]);
      const o = orders.get(key) ?? { customer: r.data.customer, reference: r.data.reference, address: r.data.address, warehouseId, dueOn: r.data.due_on, lines: [] };
      if (o.dueOn !== r.data.due_on || o.address !== r.data.address) return void problems.push({ line, message: 'has another address or date than the same order above' });
      if (o.lines.some((l) => l.itemId === item.id)) return void problems.push({ line, message: `sku: ${r.data.sku} is in this order twice` });
      o.lines.push({ itemId: item.id, qty: r.data.qty });
      orders.set(key, o);
    });
    if (problems.length) { res.status(422).json({ error: { code: 'INVALID_LINES', message: `${problems.length} lines have a problem. Nothing was saved.`, requestId: req.id, problems: problems.slice(0, 50) } }); return; }
    const made = await tx(async (db) => {
      const codes: string[] = [];
      for (const b of orders.values()) { const o = await insertOrder(db, b, req.user.id); if (o) codes.push(o.code); }
      await audit(req, 'order.import', null, { made: codes.length, known: orders.size - codes.length }, db);
      return codes;
    });
    res.status(201).json({ made, known: orders.size - made.length });
  })
  .get('/orders/:id', LOOK, async (req, res) => {
    const o = await find(req.user, req.params.id);
    const [lines, kept, sent, job] = await Promise.all([
      rows(`SELECT l.item_id, i.sku, i.name, i.unit, l.qty, (SELECT coalesce(sum(s.qty - s.reserved), 0) FROM stock s JOIN batches b ON b.id = s.batch_id WHERE s.item_id = l.item_id AND s.warehouse_id = $2 AND b.status = 'released' AND (b.expires_on IS NULL OR b.expires_on > today())) AS free,
              (SELECT coalesce(sum(s.qty), 0) FROM stock s JOIN batches b ON b.id = s.batch_id WHERE s.item_id = l.item_id AND s.warehouse_id = $2 AND b.status = 'hold') AS hold FROM order_lines l JOIN items i ON i.id = l.item_id WHERE l.order_id = $1 ORDER BY i.sku`, [o.id, o.warehouse_id]),
      rows('SELECT b.id AS batch_id, b.code AS batch, n.code AS bin, i.name, i.unit, r.qty FROM reservations r JOIN batches b ON b.id = r.batch_id JOIN items i ON i.id = b.item_id JOIN bins n ON n.id = r.bin_id WHERE r.order_id = $1 ORDER BY n.code, b.code', [o.id]),
      rows(`SELECT b.id AS batch_id, b.code AS batch, i.name, i.unit, -sum(l.qty) AS qty FROM stock_ledger l JOIN batches b ON b.id = l.batch_id JOIN items i ON i.id = b.item_id WHERE l.ref_id = $1 AND l.reason = 'dispatch' GROUP BY b.id, i.id ORDER BY b.code`, [o.id]),
      one(`SELECT status, last_error FROM jobs WHERE kind = 'shipment' AND ref_id = $1`, [o.id]),
    ]);
    res.json({ ...o, lines, kept, sent, job: job ?? null });
  })
  /** Ready for dispatch means: everything is there, released by quality, and kept for this order. */
  .post('/orders/:id/pack', need('warehouse'), async (req, res) => {
    const seen = await find(req.user, req.params.id);
    await tx(async (db) => {
      const o = await lock(db, seen.id);
      if (o.status !== 'open') throw conflict(`This order is ${o.status}`);
      const lines = await itemsOf(db, o.id);
      await lockItems(db, lines.map((l) => l.item_id));
      const few: string[] = [];
      for (const l of lines) { const found = await reserve(db, { order_id: o.id }, l.item_id, o.warehouse_id, l.qty); if (Number(found) < Number(l.qty)) few.push(`${l.name} (${Number(found)} of ${Number(l.qty)} ${l.unit})`); }
      if (few.length) throw new AppError(409, 'NOT_ENOUGH', `Not enough released goods: ${few.join(', ')}`);
      await db.query(`UPDATE orders SET status = 'packed' WHERE id = $1`, [o.id]);
      await addJob(db, 'shipment', o.id);
      await audit(req, 'order.pack', o.id, { code: o.code }, db);
    });
    res.json(await find(req.user, seen.id));
  })
  .post('/orders/:id/unpack', need('warehouse'), async (req, res) => {
    const seen = await find(req.user, req.params.id);
    await tx(async (db) => {
      const o = await lock(db, seen.id);
      if (o.status !== 'packed') throw conflict('Only a packed order can be opened again');
      await lockItems(db, (await itemsOf(db, o.id)).map((l) => l.item_id));
      await unreserve(db, { order_id: o.id });
      await db.query(`UPDATE orders SET status = 'open' WHERE id = $1`, [o.id]);
      await audit(req, 'order.unpack', o.id, { code: o.code }, db);
    });
    res.json(await find(req.user, seen.id));
  })
  .post('/orders/:id/send', need('warehouse'), async (req, res) => {
    const seen = await find(req.user, req.params.id);
    await tx(async (db) => {
      const o = await lock(db, seen.id);
      if (o.status !== 'packed') throw conflict(o.status === 'sent' ? 'This order was already sent' : 'Pack the order first');
      if (!o.tracking) throw conflict('The carrier has not answered yet. Try again in a minute.');
      await lockItems(db, (await itemsOf(db, o.id)).map((l) => l.item_id));
      for (const r of await rows('SELECT * FROM reservations WHERE order_id = $1 ORDER BY id', [o.id], db)) await useReserved(db, r, r.qty, 'dispatch', req.user.id);
      await db.query(`UPDATE orders SET status = 'sent', sent_at = now() WHERE id = $1`, [o.id]);
      await audit(req, 'order.send', o.id, { code: o.code, tracking: o.tracking }, db);
    });
    res.json(await find(req.user, seen.id));
  })
  .post('/orders/:id/cancel', need('planner'), async (req, res) => {
    const seen = await find(req.user, req.params.id);
    if (!(await one(`UPDATE orders SET status = 'cancelled' WHERE id = $1 AND status = 'open' RETURNING id`, [seen.id]))) throw conflict('Only an open order can be cancelled');
    await audit(req, 'order.cancel', seen.id, { code: seen.code });
    res.json(await find(req.user, seen.id));
  })
  .post('/webhooks/carrier', async (req, res) => {
    const raw = req.rawBody ?? '';
    if (!signatureOk(raw, String(req.headers['x-signature'] ?? ''))) throw new AppError(401, 'BAD_SIGNATURE', 'The signature is wrong');
    res.json({ result: await carrierEvent(CarrierEvent.parse(JSON.parse(raw.toString()))) });
  })
  /** Plays the computer of the carrier, for the demo. */
  .post('/sandbox/orders/:id/delivered', need('warehouse', 'admin'), async (req, res) => {
    const o = await find(req.user, req.params.id);
    if (!o.tracking) throw conflict('This order has no parcel yet');
    await carrierEvent(CarrierEvent.parse({ eventId: randomUUID(), tracking: o.tracking, status: 'delivered' }));
    res.json(await find(req.user, o.id));
  });
