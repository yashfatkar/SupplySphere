import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { need, type User } from '../auth.js';
import { config } from '../config.js';
import { sha256, signatureOk } from '../crypto.js';
import { type Db, one, rows, type Row, tx } from '../db.js';
import { AppError, audit, conflict, id, notFound, Page, paged, text } from '../http.js';
import { addJob } from './jobs.js';
import { notify } from './notify.js';
import { checkWarehouse, findBin, inMyWarehouse, lockItems, post, Qty } from './stock.js';

export const NewPurchase = z.object({ supplierId: id, warehouseId: id, expectedOn: z.iso.date().optional(), note: z.string().trim().max(500).optional(), lines: z.array(z.object({ itemId: id, qty: Qty })).min(1).max(100) });
export const Decision = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() });
export const SupplierAnswer = z.object({ answer: z.enum(['confirmed', 'declined']), promisedOn: z.iso.date().optional(), note: z.string().trim().max(500).optional() })
  .refine((v) => v.answer === 'declined' || v.promisedOn, { path: ['promisedOn'], message: 'Give the delivery date' });
export const SupplierEvent = z.object({ eventId: z.string().min(8).max(100), order: z.string().max(40), answer: z.enum(['confirmed', 'declined']), promisedOn: z.iso.date().optional() });
export const NewReceipt = z.object({ deliveryNote: text(60), binId: id, lines: z.array(z.object({ lineId: id, qty: Qty, supplierLot: text(60), expiresOn: z.iso.date().optional() })).min(1).max(100) });

/** Suppliers see only their own orders, and only after these were approved. */
function scope(user: User, p: unknown[]) {
  if (user.role === 'supplier') return `p.supplier_id = $${p.push(user.supplierId)} AND p.status NOT IN ('waiting','approved') AND NOT (p.status = 'cancelled' AND p.approved_by IS NULL)`;
  return inMyWarehouse(user, p, 'p.warehouse_id');
}
const SELECT = `SELECT p.*, s.name AS supplier, w.code AS warehouse, w.name AS warehouse_name, c.name AS created_by_name, a.name AS approved_by_name,
    p.status IN ('sent','confirmed','partly') AND coalesce(p.promised_on, p.expected_on) < today() AS late
  FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id JOIN warehouses w ON w.id = p.warehouse_id LEFT JOIN users c ON c.id = p.created_by LEFT JOIN users a ON a.id = p.approved_by`;
async function find(user: User, purchaseId: unknown): Promise<Row> {
  const p: unknown[] = [id.parse(purchaseId)];
  const found = await one(`${SELECT} WHERE p.id = $1 AND ${scope(user, p)}`, p);
  if (!found) throw notFound('Purchase order');
  return found;
}
const linesOf = (purchaseId: string, db?: Db) =>
  rows(`SELECT l.id, l.item_id, i.sku, i.name, i.unit AS base_unit, i.shelf_days, l.qty, l.unit, l.factor, l.price, l.base_qty, l.received, round(l.qty * l.price, 2) AS amount, (l.base_qty - l.received) / l.factor AS open FROM purchase_lines l JOIN items i ON i.id = l.item_id WHERE l.purchase_order_id = $1 ORDER BY i.sku`, [purchaseId], db);

/** A simple text message in the style of EDI. The same text goes to the supplier and into the download. */
export async function ediMessage(purchaseId: string, db?: Db) {
  const p = (await one(`${SELECT} WHERE p.id = $1`, [purchaseId], db))!;
  const lines = await linesOf(purchaseId, db);
  const clean = (v: unknown) => String(v).replace(/[|\r\n]/g, ' ');
  return [
    ['HDR', 'ORDERS', p.code, p.created_at.toISOString().slice(0, 10), p.supplier], ['DLV', p.warehouse, p.expected_on],
    ...lines.map((l, i) => ['LIN', i + 1, l.sku, Number(l.qty), l.unit, l.price]), ['SUM', lines.length, p.total],
  ].map((r) => r.map(clean).join('|')).join('\n') + '\n';
}
/** Sends one order to the computer of the supplier. It is a sample: the order is only saved in a table. */
export async function sendToSupplier(purchaseId: string) {
  if (config.SUPPLIER_FAIL) throw new Error('The supplier system is not answering');
  await tx(async (db) => {
    const p = (await one('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [purchaseId], db))!;
    if (p.status !== 'approved') return; // cancelled in the meantime
    await db.query('INSERT INTO sandbox_supplier_orders (purchase_order_id, message) VALUES ($1,$2) ON CONFLICT DO NOTHING', [p.id, await ediMessage(p.id, db)]);
    await db.query(`UPDATE purchase_orders SET status = 'sent' WHERE id = $1`, [p.id]);
    for (const u of await rows('SELECT id FROM users WHERE supplier_id = $1 AND active', [p.supplier_id], db)) await notify(db, u.id, `New order ${p.code}. Please confirm the delivery date.`, `po:${p.id}:${u.id}`);
  });
}
/** Saves the answer of a supplier, from the portal or from their computer. A new date can come later too. */
async function applyAnswer(db: Db, purchaseId: string, b: { answer: 'confirmed' | 'declined'; promisedOn?: string; note?: string }) {
  const p = (await one('SELECT *, today()::text AS today FROM purchase_orders WHERE id = $1 FOR UPDATE', [purchaseId], db))!;
  if (!(b.answer === 'declined' ? ['sent'] : ['sent', 'confirmed', 'partly']).includes(p.status)) throw conflict('This order cannot be answered any more');
  if (b.promisedOn && b.promisedOn < p.today) throw new AppError(400, 'INVALID_INPUT', 'The delivery date is in the past');
  await db.query(`UPDATE purchase_orders SET status = $2, promised_on = coalesce($3, promised_on), note = coalesce($4, note) WHERE id = $1`, [p.id, b.answer === 'declined' ? 'declined' : p.status === 'sent' ? 'confirmed' : p.status, b.promisedOn ?? null, b.note ?? null]);
  const late = b.promisedOn && b.promisedOn > p.expected_on;
  if (p.created_by) await notify(db, p.created_by, `${p.code}: the supplier ${b.answer === 'declined' ? 'said no' : `promised ${b.promisedOn}${late ? `, later than ${p.expected_on}` : ''}`}.`, `answer:${p.id}:${b.answer}:${b.promisedOn ?? ''}`);
}

export const purchasingRouter = Router()
  .get('/purchase-orders', need('buyer', 'supplier', 'warehouse', 'planner', 'finance', 'admin'), async (req, res) => {
    const f = Page.extend({ status: z.enum(['waiting', 'approved', 'sent', 'confirmed', 'partly', 'received', 'declined', 'cancelled']).optional() }).parse(req.query);
    const p: unknown[] = [];
    const where = [scope(req.user, p)];
    if (f.status) where.push(`p.status = $${p.push(f.status)}`);
    res.json(await paged(`${SELECT} WHERE ${where.join(' AND ')}`, p, 'created_at DESC, code DESC', f));
  })
  .post('/purchase-orders', need('buyer'), async (req, res) => {
    const b = NewPurchase.parse(req.body);
    await checkWarehouse(req.user, b.warehouseId);
    const made = await tx(async (db) => {
      const s = await one('SELECT *, (today() + lead_days)::text AS arrives, today()::text AS today FROM suppliers WHERE id = $1 AND active', [b.supplierId], db);
      if (!s) throw notFound('Supplier');
      if (b.expectedOn && b.expectedOn < s.today) throw new AppError(400, 'INVALID_INPUT', 'The delivery date is in the past');
      // Prices and units come from the agreement with the supplier, never from the browser.
      const lines = await rows(
        `SELECT x.item_id, x.unit, x.price, coalesce(u.factor, 1) AS factor, w.qty, w.qty * coalesce(u.factor, 1) AS base, w.qty >= x.min_qty AS enough, x.min_qty, i.name, i.unit AS base_unit, round(w.qty * coalesce(u.factor, 1), n.decimals) = w.qty * coalesce(u.factor, 1) AS fits
         FROM unnest($2::uuid[], $3::numeric[]) w(item_id, qty) JOIN supplier_items x ON x.item_id = w.item_id AND x.supplier_id = $1 JOIN items i ON i.id = x.item_id JOIN units n ON n.code = i.unit LEFT JOIN item_units u ON u.item_id = x.item_id AND u.unit = x.unit`,
        [s.id, b.lines.map((l) => l.itemId), b.lines.map((l) => String(l.qty))], db);
      if (new Set(b.lines.map((l) => l.itemId)).size !== b.lines.length) throw new AppError(400, 'INVALID_INPUT', 'Each item can be there only once');
      if (lines.length !== b.lines.length) throw new AppError(400, 'INVALID_INPUT', `${s.name} does not sell all of these items`);
      for (const l of lines) {
        if (!l.enough) throw new AppError(400, 'INVALID_INPUT', `${l.name}: the smallest order is ${Number(l.min_qty)} ${l.unit}`);
        if (!l.fits) throw new AppError(400, 'INVALID_INPUT', `${l.name}: this gives ${Number(l.base)} ${l.base_unit}, which is not a whole number`);
      }
      const total = (await one('SELECT round(sum(q * p), 2) AS t FROM unnest($1::numeric[], $2::numeric[]) x(q, p)', [lines.map((l) => l.qty), lines.map((l) => l.price)], db))!.t;
      const own = Number(total) <= Number(req.user.approvalLimit); // small orders need no second person
      const p = (await one('INSERT INTO purchase_orders (supplier_id, warehouse_id, status, total, expected_on, note, created_by, approved_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *', [s.id, b.warehouseId, own ? 'approved' : 'waiting', total, b.expectedOn ?? s.arrives, b.note ?? null, req.user.id, own ? req.user.id : null], db))!;
      for (const l of lines) await db.query('INSERT INTO purchase_lines (purchase_order_id, item_id, qty, unit, factor, price, base_qty) VALUES ($1,$2,$3,$4,$5,$6,$7)', [p.id, l.item_id, l.qty, l.unit, l.factor, l.price, l.base]);
      if (own) await addJob(db, 'supplier_order', p.id);
      else for (const u of await rows(`SELECT id FROM users WHERE role = 'finance' AND active AND approval_limit >= $1`, [total], db)) await notify(db, u.id, `${p.code} over INR ${total} needs your approval.`, `approve:${p.id}:${u.id}`);
      await audit(req, 'purchase.create', p.id, { code: p.code, total, status: p.status }, db);
      return p.id as string;
    });
    res.status(201).json(await find(req.user, made));
  })
  .get('/purchase-orders/:id', need('buyer', 'supplier', 'warehouse', 'planner', 'finance', 'admin'), async (req, res) => {
    const p = await find(req.user, req.params.id);
    const receipts = await rows(`SELECT r.id, r.code, r.delivery_note, r.at, u.name AS received_by, (SELECT json_agg(json_build_object('id', b.id, 'code', b.code, 'name', i.name, 'unit', i.unit, 'status', b.status, 'lot', b.supplier_lot,
      'qty', (SELECT l.qty::text FROM stock_ledger l WHERE l.batch_id = b.id AND l.reason = 'receipt')) ORDER BY b.code) FROM batches b JOIN items i ON i.id = b.item_id WHERE b.receipt_id = r.id) AS batches
      FROM receipts r LEFT JOIN users u ON u.id = r.received_by WHERE r.purchase_order_id = $1 ORDER BY r.at`, [p.id]);
    const job = req.user.role === 'supplier' ? null : await one(`SELECT status, attempts, last_error FROM jobs WHERE kind = 'supplier_order' AND ref_id = $1`, [p.id]);
    res.json({ ...p, lines: await linesOf(p.id), receipts, job });
  })
  .get('/purchase-orders/:id/message', need('buyer', 'supplier', 'admin'), async (req, res) => {
    const p = await find(req.user, req.params.id);
    res.set({ 'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="${p.code}.txt"` }).send(await ediMessage(p.id));
  })
  .post('/purchase-orders/:id/decision', need('finance'), async (req, res) => {
    const b = Decision.parse(req.body);
    const seen = await find(req.user, req.params.id);
    await tx(async (db) => {
      const p = (await one('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [seen.id], db))!;
      if (p.status !== 'waiting') throw conflict('This order was already decided');
      if (p.created_by === req.user.id) throw new AppError(403, 'FORBIDDEN', 'Another person must approve your own order');
      if (b.approve && Number(p.total) > Number(req.user.approvalLimit)) throw new AppError(403, 'ABOVE_LIMIT', `You can approve up to INR ${req.user.approvalLimit}. This order needs someone with a higher limit.`);
      await db.query(`UPDATE purchase_orders SET status = $2, approved_by = $3, note = coalesce($4, note) WHERE id = $1`, [p.id, b.approve ? 'approved' : 'cancelled', b.approve ? req.user.id : null, b.note ?? null]);
      if (b.approve) await addJob(db, 'supplier_order', p.id);
      await notify(db, p.created_by, `${p.code} was ${b.approve ? 'approved' : 'refused'}${b.note ? `: ${b.note}` : ''}.`, `decided:${p.id}`);
      await audit(req, b.approve ? 'purchase.approve' : 'purchase.refuse', p.id, { code: p.code, total: p.total }, db);
    });
    res.json(await find(req.user, seen.id));
  })
  .post('/purchase-orders/:id/cancel', need('buyer'), async (req, res) => {
    const seen = await find(req.user, req.params.id);
    const p = await one(`UPDATE purchase_orders SET status = 'cancelled' WHERE id = $1 AND status IN ('waiting','approved','sent','confirmed') RETURNING id, code`, [seen.id]);
    if (!p) throw conflict('Goods have arrived, or the order is closed. It cannot be cancelled.');
    await audit(req, 'purchase.cancel', p.id, { code: p.code });
    res.json(await find(req.user, p.id));
  })
  .post('/purchase-orders/:id/answer', need('supplier'), async (req, res) => {
    const b = SupplierAnswer.parse(req.body);
    const p = await find(req.user, req.params.id);
    await tx(async (db) => { await applyAnswer(db, p.id, b); await audit(req, `purchase.${b.answer}`, p.id, { promisedOn: b.promisedOn }, db); });
    res.json(await find(req.user, p.id));
  })
  .post('/webhooks/suppliers', async (req, res) => {
    const raw = req.rawBody ?? '';
    if (!signatureOk(raw, String(req.headers['x-signature'] ?? ''))) throw new AppError(401, 'BAD_SIGNATURE', 'The signature is wrong');
    res.json({ result: await supplierEvent(SupplierEvent.parse(JSON.parse(raw.toString()))) });
  })

  /** Goods receipt. Each line becomes a new batch on hold, with an inspection. */
  .post('/purchase-orders/:id/receipts', need('warehouse'), async (req, res) => {
    const b = NewReceipt.parse(req.body);
    const seen = await find(req.user, req.params.id);
    const hash = sha256(JSON.stringify([b.binId, [...b.lines].sort((x, y) => x.lineId.localeCompare(y.lineId))]));
    const out = await tx(async (db) => {
      const p = (await one('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [seen.id], db))!;
      const before = await one('SELECT id, code, content_hash FROM receipts WHERE purchase_order_id = $1 AND delivery_note = $2', [p.id, b.deliveryNote], db);
      if (before) {
        if (before.content_hash === hash) return { id: before.id, code: before.code, again: true }; // the same click twice
        throw conflict(`Delivery note ${b.deliveryNote} was already booked as ${before.code}`);
      }
      if (!['sent', 'confirmed', 'partly'].includes(p.status)) throw conflict('Goods can be received only for an open order that was sent to the supplier');
      await findBin(db, b.binId, p.warehouse_id);
      if (new Set(b.lines.map((l) => l.lineId)).size !== b.lines.length) throw new AppError(400, 'INVALID_INPUT', 'Each line can be there only once');
      const r = (await one('INSERT INTO receipts (purchase_order_id, delivery_note, content_hash, received_by) VALUES ($1,$2,$3,$4) RETURNING id, code', [p.id, b.deliveryNote, hash, req.user.id], db))!;
      const order = new Map((await rows('SELECT l.*, i.name, i.unit AS base_unit, i.shelf_days, u.decimals FROM purchase_lines l JOIN items i ON i.id = l.item_id JOIN units u ON u.code = i.unit WHERE l.purchase_order_id = $1', [p.id], db)).map((l) => [l.id, l]));
      if (b.lines.some((l) => !order.has(l.lineId))) throw new AppError(400, 'INVALID_INPUT', 'This line is not part of the order');
      await lockItems(db, b.lines.map((l) => order.get(l.lineId)!.item_id));
      for (const got of b.lines) {
        const l = order.get(got.lineId)!;
        const q = (await one('SELECT $1::numeric * $2::numeric AS base, round($1::numeric * $2::numeric, $3::int) = $1::numeric * $2::numeric AS fits, $4::numeric + $1::numeric * $2::numeric <= $5::numeric AS room, ($5::numeric - $4::numeric) / $2::numeric AS open, coalesce($6::date, today() + $7::int)::text AS expires, $6::date <= today() AS old',
          [String(got.qty), l.factor, l.decimals, l.received, l.base_qty, got.expiresOn ?? null, l.shelf_days], db))!;
        if (!q.fits) throw new AppError(400, 'INVALID_INPUT', `${l.name}: this gives ${Number(q.base)} ${l.base_unit}, which is not a whole number`);
        if (!q.room) throw conflict(`${l.name}: only ${Number(q.open)} ${l.unit} are still open. More than ordered cannot be booked.`);
        if (q.old) throw new AppError(400, 'INVALID_INPUT', `${l.name}: these goods have expired`);
        const batch = (await one('INSERT INTO batches (item_id, receipt_id, supplier_lot, expires_on) VALUES ($1,$2,$3,$4) RETURNING id, code', [l.item_id, r.id, got.supplierLot, q.expires], db))!;
        await post(db, { batch: batch.id, bin: b.binId, qty: q.base, reason: 'receipt', ref: r.id, actor: req.user.id });
        await db.query('UPDATE purchase_lines SET received = received + $2 WHERE id = $1', [l.id, q.base]);
        await db.query(`INSERT INTO inspections (batch_id, why) VALUES ($1,'New goods')`, [batch.id]);
      }
      const open = await one('SELECT 1 FROM purchase_lines WHERE purchase_order_id = $1 AND received < base_qty LIMIT 1', [p.id], db);
      await db.query('UPDATE purchase_orders SET status = $2 WHERE id = $1', [p.id, open ? 'partly' : 'received']);
      for (const u of await rows(`SELECT u.id FROM users u JOIN user_warehouses w ON w.user_id = u.id WHERE u.role = 'quality' AND u.active AND w.warehouse_id = $1`, [p.warehouse_id], db)) await notify(db, u.id, `${r.code}: new goods wait for your check.`, `receipt:${r.id}:${u.id}`);
      await audit(req, 'goods.receive', r.id, { code: r.code, order: p.code, note: b.deliveryNote }, db);
      return { id: r.id, code: r.code, again: false };
    });
    res.status(out.again ? 200 : 201).json(out);
  })
  /** Plays the computer of the supplier, for the demo. Real messages come signed to /webhooks/suppliers. */
  .post('/sandbox/purchase-orders/:id/answer', need('buyer', 'admin'), async (req, res) => {
    const b = SupplierAnswer.parse(req.body);
    const p = await find(req.user, req.params.id);
    await supplierEvent(SupplierEvent.parse({ eventId: randomUUID(), order: p.code, answer: b.answer, promisedOn: b.promisedOn }));
    res.json(await find(req.user, p.id));
  });

async function supplierEvent(e: z.infer<typeof SupplierEvent>) {
  return tx(async (db) => {
    if (!(await db.query('INSERT INTO webhook_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING', [e.eventId])).rowCount) return 'duplicate';
    const p = await one('SELECT id FROM purchase_orders WHERE code = $1', [e.order], db);
    if (!p) throw notFound('Purchase order');
    if (e.answer === 'confirmed' && !e.promisedOn) throw new AppError(400, 'INVALID_INPUT', 'Give the delivery date');
    await applyAnswer(db, p.id, e);
    return 'done';
  });
}
