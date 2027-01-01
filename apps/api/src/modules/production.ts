import { Router } from 'express';
import { z } from 'zod';
import { need, type User } from '../auth.js';
import { type Db, one, rows, type Row, tx } from '../db.js';
import { AppError, audit, conflict, id, notFound, Page, paged } from '../http.js';
import { notify } from './notify.js';
import { checkUnit, checkWarehouse, findBin, inMyWarehouse, lockItems, post, Qty, reserve, unreserve, useReserved } from './stock.js';

export const NewWork = z.object({ itemId: id, warehouseId: id, lineId: id, qty: Qty, dueOn: z.iso.date() });
export const Issue = z.object({ batchCode: z.string().trim().toUpperCase().max(60).optional(), qty: Qty.optional() }).refine((v) => !v.qty || v.batchCode, { path: ['batchCode'], message: 'Give the batch for this quantity' });
export const GiveBack = z.object({ batchCode: z.string().trim().toUpperCase().min(1).max(60), binId: id, qty: Qty });
const count = z.number().min(0).max(1_000_000_000).multipleOf(0.001, 'Use up to 3 decimals');
export const Output = z.object({ requestKey: id, good: count, scrap: count, binId: id.optional() }).refine((v) => v.good + v.scrap > 0, { path: ['good'], message: 'Enter how many were made' }).refine((v) => !v.good || v.binId, { path: ['binId'], message: 'Choose a bin' });
export const Stop = z.object({ lineId: id, reason: z.enum(['Machine problem', 'No material', 'No people', 'Cleaning', 'Power cut']), note: z.string().trim().max(300).optional() });

const SELECT = `SELECT w.*, i.sku, i.name, i.unit, b.version AS bom_version, l.name AS line, h.code AS warehouse,
    round(100 * (w.good + w.scrap) / w.qty)::int AS percent, w.status IN ('planned','released','in_progress') AND w.due_on < today() AS late
  FROM work_orders w JOIN items i ON i.id = w.item_id JOIN boms b ON b.id = w.bom_id JOIN lines l ON l.id = w.line_id JOIN warehouses h ON h.id = w.warehouse_id`;
async function find(user: User, workId: unknown): Promise<Row> {
  const p: unknown[] = [id.parse(workId)];
  const w = await one(`${SELECT} WHERE w.id = $1 AND ${inMyWarehouse(user, p, 'w.warehouse_id')}`, p);
  if (!w) throw notFound('Work order');
  return w;
}
const materials = (workId: string, db?: Db) => rows(
  `SELECT m.item_id, i.sku, i.name, i.unit, m.needed, m.issued, coalesce(r.qty, 0) AS reserved, m.needed - m.issued - coalesce(r.qty, 0) AS missing,
     (SELECT coalesce(sum(s.qty - s.reserved), 0) FROM stock s JOIN batches b ON b.id = s.batch_id WHERE s.item_id = m.item_id AND s.warehouse_id = w.warehouse_id AND b.status = 'released' AND (b.expires_on IS NULL OR b.expires_on > today())) AS free
   FROM work_materials m JOIN work_orders w ON w.id = m.work_order_id JOIN items i ON i.id = m.item_id LEFT JOIN (SELECT item_id, sum(qty) AS qty FROM reservations WHERE work_order_id = $1 GROUP BY item_id) r ON r.item_id = m.item_id
   WHERE m.work_order_id = $1 ORDER BY i.sku`, [workId], db);
const lock = async (db: Db, workId: string) => (await one('SELECT * FROM work_orders WHERE id = $1 FOR UPDATE', [workId], db))!;
const open = (w: Row, ...states: string[]) => { if (!states.includes(w.status)) throw conflict(`This work order is ${w.status.replace('_', ' ')}, so this step is not possible`); };

/** Keeps the missing materials for a work order. Returns what is still missing. The caller has locked the work order. */
async function keepMaterials(db: Db, w: Row) {
  const before = await materials(w.id, db);
  await lockItems(db, before.map((m) => m.item_id));
  for (const m of before) if (Number(m.missing) > 0) await reserve(db, { work_order_id: w.id }, m.item_id, w.warehouse_id, m.missing);
  return (await materials(w.id, db)).filter((m) => Number(m.missing) > 0);
}

const READ = need('planner', 'warehouse', 'quality', 'buyer', 'finance', 'admin');
const FLOOR = need('planner', 'warehouse');
export const productionRouter = Router()
  .get('/work-orders', READ, async (req, res) => {
    const f = Page.extend({ status: z.enum(['planned', 'released', 'in_progress', 'done', 'cancelled', 'active']).optional() }).parse(req.query);
    const p: unknown[] = [];
    const where = [inMyWarehouse(req.user, p, 'w.warehouse_id')];
    if (f.status === 'active') where.push(`w.status IN ('planned','released','in_progress')`);
    else if (f.status) where.push(`w.status = $${p.push(f.status)}`);
    res.json(await paged(`${SELECT} WHERE ${where.join(' AND ')}`, p, `status IN ('done','cancelled'), CASE WHEN status NOT IN ('done','cancelled') THEN due_on END, due_on DESC, code`, f));
  })
  .post('/work-orders', need('planner'), async (req, res) => {
    const b = NewWork.parse(req.body);
    await checkWarehouse(req.user, b.warehouseId);
    const made = await tx(async (db) => {
      const bom = await one(`SELECT b.* FROM boms b JOIN items i ON i.id = b.item_id AND i.active WHERE b.item_id = $1 AND b.status = 'active'`, [b.itemId], db);
      if (!bom) throw conflict('This item has no active bill of materials');
      await checkUnit(db, b.itemId, b.qty);
      if (!(await one('SELECT 1 FROM lines WHERE id = $1 AND warehouse_id = $2', [b.lineId, b.warehouseId], db))) throw new AppError(400, 'INVALID_INPUT', 'Choose a line of this warehouse');
      if ((await one('SELECT $1::date < today() AS past', [b.dueOn], db))!.past) throw new AppError(400, 'INVALID_INPUT', 'The date is in the past');
      const w = (await one('INSERT INTO work_orders (item_id, bom_id, warehouse_id, line_id, qty, due_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, code', [b.itemId, bom.id, b.warehouseId, b.lineId, b.qty, b.dueOn, req.user.id], db))!;
      // Need = pieces x quantity x (1 + scrap), always rounded up to what can be counted.
      await db.query(
        `INSERT INTO work_materials (work_order_id, item_id, needed) SELECT $1, l.item_id, ceil($3::numeric * l.qty * (1 + l.scrap_percent / 100) * power(10::numeric, u.decimals)) / power(10::numeric, u.decimals)
         FROM bom_lines l JOIN items i ON i.id = l.item_id JOIN units u ON u.code = i.unit WHERE l.bom_id = $2`, [w.id, bom.id, String(b.qty)]);
      await audit(req, 'work.create', w.id, { code: w.code, qty: b.qty }, db);
      return w.id as string;
    });
    res.status(201).json(await find(req.user, made));
  })
  .get('/work-orders/:id', READ, async (req, res) => {
    const w = await find(req.user, req.params.id);
    const [needed, kept, used, outputs] = await Promise.all([
      materials(w.id),
      rows('SELECT r.id, r.item_id, r.qty, b.id AS batch_id, b.code AS batch, n.code AS bin FROM reservations r JOIN batches b ON b.id = r.batch_id JOIN bins n ON n.id = r.bin_id WHERE r.work_order_id = $1 ORDER BY n.code, b.code', [w.id]),
      rows(`SELECT b.id AS batch_id, b.code AS batch, i.name, i.unit, -sum(l.qty) AS qty FROM stock_ledger l JOIN batches b ON b.id = l.batch_id JOIN items i ON i.id = l.item_id WHERE l.ref_id = $1 AND l.reason = 'issue' GROUP BY b.id, i.id HAVING sum(l.qty) <> 0 ORDER BY i.name, b.code`, [w.id]),
      rows('SELECT o.id, o.good, o.scrap, o.at, u.name AS actor, b.id AS batch_id, b.code AS batch, b.status FROM outputs o LEFT JOIN batches b ON b.id = o.batch_id LEFT JOIN users u ON u.id = o.actor_id WHERE o.work_order_id = $1 ORDER BY o.at', [w.id]),
    ]);
    res.json({ ...w, materials: needed, kept, used, outputs });
  })
  /** All materials or nothing. So two orders never both get half and both wait. */
  .post('/work-orders/:id/release', need('planner'), async (req, res) => {
    const seen = await find(req.user, req.params.id);
    await tx(async (db) => {
      const w = await lock(db, seen.id);
      open(w, 'planned');
      const missing = await keepMaterials(db, w);
      if (missing.length) throw new AppError(409, 'NOT_ENOUGH', `Not enough material: ${missing.map((m) => `${m.name} (${Number(m.missing)} ${m.unit} missing)`).join(', ')}`);
      await db.query(`UPDATE work_orders SET status = 'released' WHERE id = $1`, [w.id]);
      for (const u of await rows(`SELECT u.id FROM users u JOIN user_warehouses x ON x.user_id = u.id WHERE u.role = 'warehouse' AND u.active AND x.warehouse_id = $1`, [w.warehouse_id], db)) await notify(db, u.id, `${w.code}: please bring the material to the line.`, `release:${w.id}:${u.id}`);
      await audit(req, 'work.release', w.id, { code: w.code }, db);
    });
    res.json(await find(req.user, seen.id));
  })
  /** After quality stopped a batch, this looks for other batches. */
  .post('/work-orders/:id/reserve', need('planner'), async (req, res) => {
    const seen = await find(req.user, req.params.id);
    const missing = await tx(async (db) => { const w = await lock(db, seen.id); open(w, 'released', 'in_progress'); return keepMaterials(db, w); });
    res.json({ missing: missing.map((m) => ({ name: m.name, qty: m.missing, unit: m.unit })) });
  })
  .post('/work-orders/:id/cancel', need('planner'), async (req, res) => {
    const seen = await find(req.user, req.params.id);
    await tx(async (db) => {
      const w = await lock(db, seen.id);
      open(w, 'planned', 'released');
      await lockItems(db, (await materials(w.id, db)).map((m) => m.item_id));
      await unreserve(db, { work_order_id: w.id });
      await db.query(`UPDATE work_orders SET status = 'cancelled' WHERE id = $1`, [w.id]);
      await audit(req, 'work.cancel', w.id, { code: w.code }, db);
    });
    res.json(await find(req.user, seen.id));
  })
  /** Takes reserved material out of the stock for this work order: one scanned batch, or everything. */
  .post('/work-orders/:id/issue', need('warehouse'), async (req, res) => {
    const b = Issue.parse(req.body);
    const seen = await find(req.user, req.params.id);
    await tx(async (db) => {
      const w = await lock(db, seen.id);
      open(w, 'released', 'in_progress');
      await lockItems(db, (await rows('SELECT item_id FROM work_materials WHERE work_order_id = $1', [w.id], db)).map((m) => m.item_id));
      const kept = await rows(`SELECT r.*, x.code FROM reservations r JOIN batches x ON x.id = r.batch_id WHERE r.work_order_id = $1 ${b.batchCode ? 'AND x.code = $2' : ''} ORDER BY r.created_at, r.id`, b.batchCode ? [w.id, b.batchCode] : [w.id], db);
      if (!kept.length) throw conflict(b.batchCode ? `${b.batchCode} is not reserved for this work order` : 'Nothing is reserved for this work order');
      if (b.qty) await checkUnit(db, kept[0]!.item_id, b.qty);
      const plan = b.qty
        ? await rows(`WITH k AS (SELECT r.id, r.qty, sum(r.qty) OVER (ORDER BY r.created_at, r.id) AS upto, sum(r.qty) OVER () AS total FROM reservations r JOIN batches x ON x.id = r.batch_id WHERE r.work_order_id = $1 AND x.code = $2)
            SELECT id, least(qty, $3::numeric - (upto - qty))::text AS qty, total >= $3::numeric AS ok FROM k WHERE upto - qty < $3::numeric`, [w.id, b.batchCode, String(b.qty)], db)
        : kept.map((k) => ({ id: k.id, qty: k.qty, ok: true }));
      if (!plan[0]!.ok) throw conflict('This is more than what is reserved from this batch');
      for (const x of plan) {
        const r = kept.find((k) => k.id === x.id)!;
        await useReserved(db, r, x.qty, 'issue', req.user.id);
        await db.query('UPDATE work_materials SET issued = issued + $3::numeric WHERE work_order_id = $1 AND item_id = $2', [w.id, r.item_id, x.qty]);
      }
      await db.query(`UPDATE work_orders SET status = 'in_progress' WHERE id = $1`, [w.id]);
      await audit(req, 'work.issue', w.id, { code: w.code, batch: b.batchCode ?? 'all', qty: b.qty }, db);
    });
    res.json(await find(req.user, seen.id));
  })
  /** Brings unused material back into the stock. */
  .post('/work-orders/:id/return', need('warehouse'), async (req, res) => {
    const b = GiveBack.parse(req.body);
    const seen = await find(req.user, req.params.id);
    await tx(async (db) => {
      const w = await lock(db, seen.id);
      open(w, 'in_progress');
      await findBin(db, b.binId, w.warehouse_id);
      const batch = await one('SELECT id, item_id FROM batches WHERE code = $1', [b.batchCode], db);
      if (!batch) throw notFound('Batch');
      await checkUnit(db, batch.item_id, b.qty);
      await lockItems(db, [batch.item_id]);
      const s = (await one(
        `SELECT (SELECT coalesce(-sum(qty), 0) FROM stock_ledger WHERE ref_id = $1 AND batch_id = $2 AND reason = 'issue') >= $3::numeric AS there,
           EXISTS (SELECT 1 FROM work_materials m WHERE m.work_order_id = $1 AND m.item_id = $4 AND (m.issued - $3::numeric) * $5::numeric >= m.needed * $6::numeric) AS spare`, [w.id, batch.id, String(b.qty), batch.item_id, w.qty, (await one('SELECT good + scrap AS n FROM work_orders WHERE id = $1', [w.id], db))!.n], db))!;
      if (!s.there) throw conflict('This is more than what was issued from this batch');
      if (!s.spare) throw conflict('This material is already used in finished pieces');
      await post(db, { batch: batch.id, bin: b.binId, qty: String(b.qty), reason: 'issue', ref: w.id, actor: req.user.id });
      await db.query('UPDATE work_materials SET issued = issued - $3::numeric WHERE work_order_id = $1 AND item_id = $2', [w.id, batch.item_id, String(b.qty)]);
      await audit(req, 'work.return', w.id, { code: w.code, batch: b.batchCode, qty: b.qty }, db);
    });
    res.json(await find(req.user, seen.id));
  })
  /** Books finished pieces. Good pieces become a new batch on hold, until quality has checked it. */
  .post('/work-orders/:id/outputs', FLOOR, async (req, res) => {
    const b = Output.parse(req.body);
    const seen = await find(req.user, req.params.id);
    const again = await tx(async (db) => {
      const w = await lock(db, seen.id);
      const before = await one('SELECT work_order_id FROM outputs WHERE request_key = $1', [b.requestKey], db);
      if (before) { if (before.work_order_id !== w.id) throw conflict('This request was used before'); return true; }
      open(w, 'in_progress');
      await checkUnit(db, w.item_id, b.good); await checkUnit(db, w.item_id, b.scrap);
      const n = (await one('SELECT $2::numeric + $3::numeric + $4::numeric + $5::numeric AS total, $2::numeric + $3::numeric + $4::numeric + $5::numeric <= $1::numeric AS ok, $1::numeric - $2::numeric - $3::numeric AS open', [w.qty, w.good, w.scrap, String(b.good), String(b.scrap)], db))!;
      if (!n.ok) throw conflict(`Only ${Number(n.open)} are still open in this work order`);
      const few = await rows('SELECT i.name FROM work_materials m JOIN items i ON i.id = m.item_id WHERE m.work_order_id = $1 AND m.issued * $2::numeric < m.needed * $3::numeric ORDER BY i.name', [w.id, w.qty, n.total], db);
      if (few.length) throw conflict(`First issue enough ${few.map((f) => f.name).join(', ')} for this quantity`);
      let batchId: string | null = null;
      if (b.good) {
        await findBin(db, b.binId!, w.warehouse_id);
        await lockItems(db, [w.item_id]);
        const batch = (await one('INSERT INTO batches (item_id, work_order_id, expires_on) SELECT id, $2, today() + shelf_days FROM items WHERE id = $1 RETURNING id, code', [w.item_id, w.id], db))!;
        batchId = batch.id;
        await post(db, { batch: batch.id, bin: b.binId!, qty: String(b.good), reason: 'output', ref: w.id, actor: req.user.id });
        await db.query(`INSERT INTO inspections (batch_id, why) VALUES ($1,'New production')`, [batch.id]);
      }
      await db.query('INSERT INTO outputs (work_order_id, request_key, good, scrap, batch_id, actor_id) VALUES ($1,$2,$3,$4,$5,$6)', [w.id, b.requestKey, b.good, b.scrap, batchId, req.user.id]);
      await db.query(`UPDATE work_orders SET good = good + $2, scrap = scrap + $3, status = CASE WHEN good + scrap + $2 + $3 = qty THEN 'done' ELSE status END WHERE id = $1`, [w.id, b.good, b.scrap]);
      await audit(req, 'work.output', w.id, { code: w.code, good: b.good, scrap: b.scrap }, db);
      return false;
    });
    res.status(again ? 200 : 201).json(await find(req.user, seen.id));
  })
  /** Ends a work order before all pieces are made. Material that was reserved is free again. */
  .post('/work-orders/:id/finish', need('planner'), async (req, res) => {
    const seen = await find(req.user, req.params.id);
    await tx(async (db) => {
      const w = await lock(db, seen.id);
      open(w, 'in_progress');
      const spare = await rows('SELECT i.name FROM work_materials m JOIN items i ON i.id = m.item_id WHERE m.work_order_id = $1 AND floor((m.issued - m.needed * ($3::numeric + $4::numeric) / $2::numeric) * power(10, (SELECT decimals FROM units WHERE code = i.unit))) >= 1', [w.id, w.qty, w.good, w.scrap], db);
      if (spare.length) throw conflict(`First bring the unused ${spare.map((s) => s.name).join(', ')} back into the stock`);
      await lockItems(db, (await materials(w.id, db)).map((m) => m.item_id));
      await unreserve(db, { work_order_id: w.id });
      await db.query(`UPDATE work_orders SET status = 'done' WHERE id = $1`, [w.id]);
      await audit(req, 'work.finish', w.id, { code: w.code, good: w.good, scrap: w.scrap }, db);
    });
    res.json(await find(req.user, seen.id));
  })

  .get('/downtimes', READ, async (req, res) => {
    const p: unknown[] = [];
    res.json(await paged(`SELECT d.id, d.reason, d.note, d.started_at, d.ended_at, l.name AS line, h.code AS warehouse FROM downtimes d JOIN lines l ON l.id = d.line_id JOIN warehouses h ON h.id = l.warehouse_id WHERE ${inMyWarehouse(req.user, p, 'l.warehouse_id')}`, p, 'ended_at IS NULL DESC, started_at DESC', Page.parse(req.query)));
  })
  .post('/downtimes', FLOOR, async (req, res) => {
    const b = Stop.parse(req.body);
    const l = await one('SELECT warehouse_id FROM lines WHERE id = $1', [b.lineId]);
    if (!l) throw notFound('Line');
    await checkWarehouse(req.user, l.warehouse_id);
    const d = await one('INSERT INTO downtimes (line_id, reason, note, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT (line_id) WHERE ended_at IS NULL DO NOTHING RETURNING id', [b.lineId, b.reason, b.note ?? null, req.user.id]);
    if (!d) throw conflict('This line is already stopped');
    res.status(201).json(d);
  })
  .post('/downtimes/:id/end', FLOOR, async (req, res) => {
    const p: unknown[] = [id.parse(req.params.id)];
    const d = await one(`UPDATE downtimes d SET ended_at = now() FROM lines l WHERE d.id = $1 AND l.id = d.line_id AND d.ended_at IS NULL AND ${inMyWarehouse(req.user, p, 'l.warehouse_id')} RETURNING d.id`, p);
    if (!d) throw notFound('Open stop');
    res.json(d);
  });
