import { Router } from 'express';
import { z } from 'zod';
import { need } from '../auth.js';
import { one, rows, tx } from '../db.js';
import { AppError, audit, conflict, id, notFound, Page, paged, text } from '../http.js';

const cash = z.number().min(0).max(100_000_000).multipleOf(0.01);
export const NewItem = z.object({
  sku: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,30}$/, 'Use letters, numbers and "-"'), name: text(120), kind: z.enum(['raw', 'part', 'finished']), unit: z.enum(['pc', 'm', 'kg', 'l']),
  cost: cash, safetyStock: z.number().min(0).max(1_000_000_000).multipleOf(0.001).default(0), leadDays: z.number().int().min(0).max(365).default(1), shelfDays: z.number().int().positive().max(3650).optional(),
});
export const NewUnit = z.object({ unit: z.string().trim().toLowerCase().regex(/^[a-z]{1,20}$/, 'Use letters only'), factor: z.number().positive().max(1_000_000).multipleOf(0.000001) });
export const NewCheck = z.object({ name: text(60), unit: z.string().trim().max(20).default(''), min: z.number().multipleOf(0.001).optional(), max: z.number().multipleOf(0.001).optional() })
  .refine((v) => v.min !== undefined || v.max !== undefined, { path: ['min'], message: 'Give a lowest or a highest value' }).refine((v) => v.min === undefined || v.max === undefined || v.min <= v.max, { path: ['max'], message: 'This is below the lowest value' });
export const NewSupplier = z.object({ name: text(120), email: z.email().toLowerCase(), leadDays: z.number().int().min(0).max(365) });
export const SupplierItem = z.object({ itemId: id, unit: z.string().trim().toLowerCase().max(20), price: cash.positive(), minQty: z.number().positive().max(1_000_000).multipleOf(0.001).default(1) });
export const NewBom = z.object({ minutes: z.number().positive().max(10_000).multipleOf(0.01), lines: z.array(z.object({ itemId: id, qty: z.number().positive().max(1_000_000).multipleOf(0.000001), scrapPercent: z.number().min(0).max(50).multipleOf(0.01).default(0) })).min(1, 'Add at least one material').max(100) });
const STAFF = need('buyer', 'warehouse', 'planner', 'quality', 'finance', 'admin');

export const itemsRouter = Router()
  .get('/items', STAFF, async (req, res) => {
    const f = Page.extend({ search: z.string().trim().max(100).default(''), kind: z.enum(['raw', 'part', 'finished']).optional() }).parse(req.query);
    const p: unknown[] = [`%${f.search.replace(/[\\%_]/g, '\\$&')}%`];
    res.json(await paged(`SELECT i.id, i.sku, i.name, i.kind, i.unit, i.cost, i.safety_stock, i.lead_days, (SELECT version FROM boms b WHERE b.item_id = i.id AND b.status = 'active') AS bom_version
      FROM items i WHERE i.active AND (i.sku ILIKE $1 OR i.name ILIKE $1) ${f.kind ? `AND i.kind = $${p.push(f.kind)}` : ''}`, p, `array_position(ARRAY['finished','part','raw'], kind), sku`, f));
  })
  .post('/items', need('planner', 'admin'), async (req, res) => {
    const b = NewItem.parse(req.body);
    const i = await one('INSERT INTO items (sku, name, kind, unit, cost, safety_stock, lead_days, shelf_days) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (sku) DO NOTHING RETURNING *', [b.sku, b.name, b.kind, b.unit, b.cost, b.safetyStock, b.leadDays, b.shelfDays ?? null]);
    if (!i) throw conflict('This SKU is already used');
    await audit(req, 'item.create', i.id, { sku: b.sku });
    res.status(201).json(i);
  })
  .get('/items/:id', STAFF, async (req, res) => {
    const itemId = id.parse(req.params.id);
    const i = await one('SELECT * FROM items WHERE id = $1', [itemId]);
    if (!i) throw notFound('Item');
    const [units, checks, suppliers, boms, usedIn] = await Promise.all([
      rows('SELECT unit, factor FROM item_units WHERE item_id = $1 ORDER BY factor', [itemId]), rows('SELECT id, name, unit, min, max FROM item_checks WHERE item_id = $1 ORDER BY name', [itemId]),
      rows('SELECT s.id, s.name, s.lead_days, x.unit, x.price, x.min_qty FROM supplier_items x JOIN suppliers s ON s.id = x.supplier_id WHERE x.item_id = $1 ORDER BY x.price', [itemId]),
      rows(`SELECT b.id, b.version, b.status, b.minutes, b.created_at, u.name AS created_by, (SELECT json_agg(json_build_object('item_id', i.id, 'sku', i.sku, 'name', i.name, 'unit', i.unit, 'qty', l.qty::text, 'scrap_percent', l.scrap_percent::text) ORDER BY i.sku)
            FROM bom_lines l JOIN items i ON i.id = l.item_id WHERE l.bom_id = b.id) AS lines FROM boms b LEFT JOIN users u ON u.id = b.created_by WHERE b.item_id = $1 ORDER BY b.version DESC`, [itemId]),
      rows(`SELECT i.id, i.sku, i.name, l.qty FROM bom_lines l JOIN boms b ON b.id = l.bom_id AND b.status = 'active' JOIN items i ON i.id = b.item_id WHERE l.item_id = $1 ORDER BY i.sku`, [itemId]),
    ]);
    res.json({ ...i, units, checks, suppliers, boms, usedIn });
  })
  .post('/items/:id/units', need('planner', 'buyer', 'admin'), async (req, res) => {
    const b = NewUnit.parse(req.body);
    const itemId = id.parse(req.params.id);
    const i = await one('SELECT unit FROM items WHERE id = $1', [itemId]);
    if (!i) throw notFound('Item');
    if (i.unit === b.unit || (await one('SELECT 1 FROM item_units WHERE item_id = $1 AND unit = $2', [itemId, b.unit]))) throw conflict('This unit is already there');
    await rows('INSERT INTO item_units (item_id, unit, factor) VALUES ($1,$2,$3)', [itemId, b.unit, b.factor]);
    await audit(req, 'item.unit', itemId, b);
    res.status(201).json({ ok: true });
  })
  .post('/items/:id/checks', need('quality', 'admin'), async (req, res) => {
    const b = NewCheck.parse(req.body);
    const itemId = id.parse(req.params.id);
    if (!(await one('SELECT 1 FROM items WHERE id = $1', [itemId]))) throw notFound('Item');
    await rows('INSERT INTO item_checks (item_id, name, unit, min, max) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (item_id, name) DO UPDATE SET unit = EXCLUDED.unit, min = EXCLUDED.min, max = EXCLUDED.max', [itemId, b.name, b.unit, b.min ?? null, b.max ?? null]);
    await audit(req, 'item.check', itemId, b);
    res.status(201).json({ ok: true });
  })

  // A bill of materials (BOM) is never changed. A change is a new version.
  .post('/items/:id/boms', need('planner'), async (req, res) => {
    const b = NewBom.parse(req.body);
    const itemId = id.parse(req.params.id);
    const ids = b.lines.map((l) => l.itemId);
    if (new Set(ids).size !== ids.length) throw new AppError(400, 'INVALID_INPUT', 'Each material can be there only once');
    res.status(201).json(await tx(async (db) => {
      const i = await one('SELECT * FROM items WHERE id = $1 FOR UPDATE', [itemId], db); // versions get their numbers one after the other
      if (!i) throw notFound('Item');
      if (i.kind === 'raw') throw conflict('A raw material is bought, not made');
      if ((await rows(`SELECT 1 FROM items WHERE id = ANY($1) AND active AND kind <> 'finished'`, [ids], db)).length !== ids.length) throw new AppError(400, 'INVALID_INPUT', 'Use only raw materials and parts');
      const made = (await one('INSERT INTO boms (item_id, version, minutes, created_by) SELECT $1, coalesce(max(version), 0) + 1, $2, $3 FROM boms WHERE item_id = $1 RETURNING *', [itemId, b.minutes, req.user.id], db))!;
      for (const l of b.lines) await db.query('INSERT INTO bom_lines VALUES ($1,$2,$3,$4)', [made.id, l.itemId, l.qty, l.scrapPercent]);
      await audit(req, 'bom.create', made.id, { sku: i.sku, version: made.version }, db);
      return made;
    }));
  })
  .post('/boms/:id/activate', need('planner'), async (req, res) => {
    res.json(await tx(async (db) => {
      await db.query(`SELECT pg_advisory_xact_lock(hashtext('bom'))`); // two activations at once could make a circle that each one alone does not see
      const b = await one(`SELECT b.*, i.sku FROM boms b JOIN items i ON i.id = b.item_id WHERE b.id = $1 FOR UPDATE OF b`, [id.parse(req.params.id)], db);
      if (!b) throw notFound('Bill of materials');
      if (b.status === 'active') throw conflict('This version is already active');
      const circle = await one(
        `WITH RECURSIVE inside AS (SELECT item_id FROM bom_lines WHERE bom_id = $1 UNION SELECT l.item_id FROM inside x JOIN boms b ON b.item_id = x.item_id AND b.status = 'active' JOIN bom_lines l ON l.bom_id = b.id)
         SELECT 1 FROM inside WHERE item_id = $2`, [b.id, b.item_id], db);
      if (circle) throw conflict(`${b.sku} would need itself as a material`);
      const empty = await rows(`SELECT i.sku FROM bom_lines l JOIN items i ON i.id = l.item_id WHERE l.bom_id = $1 AND i.kind = 'part' AND NOT EXISTS (SELECT 1 FROM boms x WHERE x.item_id = i.id AND x.status = 'active')`, [b.id], db);
      if (empty.length) throw conflict(`First make an active bill of materials for ${empty.map((e) => e.sku).join(', ')}`);
      await db.query(`UPDATE boms SET status = 'retired' WHERE item_id = $1 AND status = 'active'`, [b.item_id]);
      await audit(req, 'bom.activate', b.id, { sku: b.sku, version: b.version }, db);
      return one(`UPDATE boms SET status = 'active' WHERE id = $1 RETURNING *`, [b.id], db);
    }));
  })

  .get('/suppliers', need('buyer', 'planner', 'finance', 'admin'), async (_req, res) => {
    res.json({ data: await rows(`SELECT s.id, s.name, s.email, s.lead_days, coalesce((SELECT json_agg(json_build_object('item_id', i.id, 'sku', i.sku, 'name', i.name, 'base_unit', i.unit, 'unit', x.unit, 'price', x.price::text, 'min_qty', x.min_qty::text,
      'factor', coalesce(u.factor, 1)::text) ORDER BY i.sku) FROM supplier_items x JOIN items i ON i.id = x.item_id LEFT JOIN item_units u ON u.item_id = i.id AND u.unit = x.unit WHERE x.supplier_id = s.id), '[]') AS items FROM suppliers s WHERE s.active ORDER BY s.name`) });
  })
  .post('/suppliers', need('buyer'), async (req, res) => {
    const b = NewSupplier.parse(req.body);
    const s = await one('INSERT INTO suppliers (name, email, lead_days) VALUES ($1,$2,$3) ON CONFLICT (name) DO NOTHING RETURNING *', [b.name, b.email, b.leadDays]);
    if (!s) throw conflict('A supplier with this name already exists');
    await audit(req, 'supplier.create', s.id, { name: b.name });
    res.status(201).json(s);
  })
  .put('/suppliers/:id/items', need('buyer'), async (req, res) => {
    const b = SupplierItem.parse(req.body);
    const supplierId = id.parse(req.params.id);
    if (!(await one('SELECT 1 FROM suppliers WHERE id = $1', [supplierId]))) throw notFound('Supplier');
    const i = await one(`SELECT i.unit = $2 OR EXISTS (SELECT 1 FROM item_units u WHERE u.item_id = i.id AND u.unit = $2) AS known FROM items i WHERE i.id = $1 AND i.kind = 'raw'`, [b.itemId, b.unit]);
    if (!i) throw new AppError(400, 'INVALID_INPUT', 'Choose a raw material');
    if (!i.known) throw new AppError(400, 'INVALID_INPUT', `First add the unit "${b.unit}" to the item`);
    await rows('INSERT INTO supplier_items VALUES ($1,$2,$3,$4,$5) ON CONFLICT (supplier_id, item_id) DO UPDATE SET unit = EXCLUDED.unit, price = EXCLUDED.price, min_qty = EXCLUDED.min_qty', [supplierId, b.itemId, b.unit, b.price, b.minQty]);
    await audit(req, 'supplier.price', supplierId, b);
    res.json({ ok: true });
  });
