import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { log, one, pool, rows, type Row, tx } from './db.js';
import { ediMessage } from './modules/purchasing.js';
import { post } from './modules/stock.js';

export const DEMO_PASSWORD = 'Demo@1234';

/** Adds a small lamp factory with nine weeks of history. Does nothing if data is already there. */
export async function seed() {
  if (await one('SELECT 1 FROM users LIMIT 1')) return;
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  await tx(async (db) => {
    const get = async (sql: string, p: unknown[] = []) => (await one(sql, p, db))!;
    const day = (n: number) => `today() + (${Math.trunc(n)})`; // only our own numbers, never input
    const at = (daysAgo: number, hour = 11) => new Date(Date.now() - daysAgo * 86_400_000 - Math.max(0, hour - 11) * 60_000).toISOString();

    // ---- Places ----
    const pune = (await get(`INSERT INTO plants (code, name) VALUES ('PUNE','Pune plant') RETURNING id`)).id;
    const nashik = (await get(`INSERT INTO plants (code, name) VALUES ('NASHIK','Nashik plant') RETURNING id`)).id;
    const w1 = (await get(`INSERT INTO warehouses (plant_id, code, name) VALUES ($1,'PUN-1','Pune main warehouse') RETURNING id`, [pune])).id as string;
    const w2 = (await get(`INSERT INTO warehouses (plant_id, code, name) VALUES ($1,'NSK-1','Nashik warehouse') RETURNING id`, [nashik])).id as string;
    const bin = async (warehouse: string, code: string) => (await get('INSERT INTO bins (warehouse_id, code) VALUES ($1,$2) RETURNING id', [warehouse, code])).id as string;
    const [a1, a2, a3, f1] = [await bin(w1, 'PUN-A1'), await bin(w1, 'PUN-A2'), await bin(w1, 'PUN-A3'), await bin(w1, 'PUN-F1')];
    const n1 = await bin(w2, 'NSK-A1');
    const line = async (w: string, name: string, hours: number) => (await get('INSERT INTO lines (warehouse_id, name, hours_per_day) VALUES ($1,$2,$3) RETURNING id', [w, name, hours])).id as string;
    const [assembly, paintShop] = [await line(w1, 'Assembly line', 8), await line(w1, 'Paint shop', 8)];
    await line(w2, 'Assembly line', 8);

    // ---- Items ----
    const items: Record<string, Row> = {};
    const item = async (sku: string, name: string, kind: string, unit: string, cost: number, safety: number, lead: number, other?: [string, number], checks: [string, string, number | null, number | null][] = [], shelf: number | null = null) => {
      const i = await get('INSERT INTO items (sku, name, kind, unit, cost, safety_stock, lead_days, shelf_days) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *', [sku, name, kind, unit, cost, safety, lead, shelf]);
      if (other) await db.query('INSERT INTO item_units VALUES ($1,$2,$3)', [i.id, ...other]);
      for (const c of checks) await db.query('INSERT INTO item_checks (item_id, name, unit, min, max) VALUES ($1,$2,$3,$4,$5)', [i.id, ...c]);
      items[sku] = { ...i, other };
    };
    await item('TUBE-25', 'Steel tube', 'raw', 'm', 82, 60, 7, ['bundle', 60], [['Width', 'mm', 24.8, 25.2]]);
    await item('PLATE-B', 'Base plate', 'raw', 'pc', 108, 60, 7, ['pallet', 40], [['Weight', 'g', 880, 920]]);
    await item('PAINT-BLK', 'Black paint', 'raw', 'l', 310, 10, 10, ['can', 5], [], 365);
    await item('CABLE-2C', 'Cable', 'raw', 'm', 17, 150, 10, ['roll', 100], [['Resistance', 'ohm', null, 0.5]]);
    await item('BULB-LED', 'LED bulb', 'raw', 'pc', 92, 80, 6, ['box', 50], [['Brightness', 'lm', 760, 840]]);
    await item('SWITCH-R', 'Switch', 'raw', 'pc', 20, 80, 6, ['box', 100]);
    await item('CARTON-M', 'Carton', 'raw', 'pc', 28, 50, 4, ['bundle', 25]);
    await item('STAND', 'Painted stand', 'part', 'pc', 300, 20, 2, undefined, [['Height', 'cm', 41, 43]]);
    await item('LAMP-DESK', 'Desk lamp', 'finished', 'pc', 680, 20, 2, undefined, [['Light', 'lm', 740, 860], ['Insulation', 'Mohm', 2, null]]);
    await item('LAMP-FLOOR', 'Floor lamp', 'finished', 'pc', 1150, 10, 3, undefined, [['Light', 'lm', 1480, 1720], ['Insulation', 'Mohm', 2, null]]);

    // ---- Suppliers and people ----
    const supplier = async (name: string, lead: number, prices: [string, number, number?][]) => {
      const s = (await get('INSERT INTO suppliers (name, email, lead_days) VALUES ($1,$2,$3) RETURNING id', [name, `sales@${name.toLowerCase().replace(/[^a-z]/g, '')}.test`, lead])).id as string;
      for (const [sku, price, min] of prices) await db.query('INSERT INTO supplier_items VALUES ($1,$2,$3,$4,$5)', [s, items[sku]!.id, items[sku]!.other[0], price, min ?? 1]);
      return s;
    };
    const bright = await supplier('Bright Bulbs', 6, [['BULB-LED', 4500, 2], ['SWITCH-R', 1950]]);
    const metals = await supplier('Metro Metals', 7, [['TUBE-25', 4800], ['PLATE-B', 4200]]);
    const wire = await supplier('Wire and Paint Co', 10, [['CABLE-2C', 1680], ['PAINT-BLK', 1520]]);
    const pack = await supplier('PackRight', 4, [['CARTON-M', 690, 2]]);
    await supplier('Lumen Traders', 9, [['BULB-LED', 4700]]);
    const user = async (email: string, name: string, role: string, more: { supplier?: string; limit?: number; places?: string[] } = {}) => {
      const u = (await get('INSERT INTO users (email, name, password_hash, role, supplier_id, approval_limit) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [`${email}@demo.test`, name, hash, role, more.supplier ?? null, more.limit ?? 0])).id as string;
      for (const w of more.places ?? []) await db.query('INSERT INTO user_warehouses VALUES ($1,$2)', [u, w]);
      return u;
    };
    const buyer = await user('buyer', 'Rekha Nair', 'buyer', { limit: 50_000 });
    await user('supplier', 'Imran Sheikh', 'supplier', { supplier: bright });
    await user('supplier2', 'Tara Menon', 'supplier', { supplier: metals });
    const keeper = await user('warehouse', 'Suresh Kale', 'warehouse', { places: [w1] });
    await user('warehouse2', 'Anita Das', 'warehouse', { places: [w2] });
    const planner = await user('planner', 'Farah Qureshi', 'planner', { places: [w1] });
    const quality = await user('quality', 'Joseph Mathew', 'quality', { places: [w1] });
    const finance = await user('finance', 'Latha Rao', 'finance', { limit: 500_000 });
    await user('admin', 'Arjun Bose', 'admin');

    // ---- Bills of materials ----
    const boms: Record<string, string> = {};
    const bom = async (sku: string, minutes: number, lines: [string, number, number][]) => {
      boms[sku] = (await get(`INSERT INTO boms (item_id, version, status, minutes, created_by, created_at) VALUES ($1,1,'active',$2,$3, now() - interval '70 days') RETURNING id`, [items[sku]!.id, minutes, planner])).id;
      for (const [m, qty, scrap] of lines) await db.query('INSERT INTO bom_lines VALUES ($1,$2,$3,$4)', [boms[sku], items[m]!.id, qty, scrap]);
    };
    await bom('STAND', 4, [['TUBE-25', 1.2, 3], ['PLATE-B', 1, 0], ['PAINT-BLK', 0.05, 10]]);
    await bom('LAMP-DESK', 6, [['STAND', 1, 0], ['BULB-LED', 1, 0], ['CABLE-2C', 1.8, 2], ['SWITCH-R', 1, 0], ['CARTON-M', 1, 0]]);
    await bom('LAMP-FLOOR', 9, [['STAND', 1, 0], ['TUBE-25', 0.9, 3], ['BULB-LED', 2, 0], ['CABLE-2C', 2.5, 0], ['SWITCH-R', 1, 0], ['CARTON-M', 1, 0]]);

    // ---- Helpers that write history the same way the app does: every change goes through the ledger ----
    const limits = async (itemId: string) => rows('SELECT name, unit, min, max FROM item_checks WHERE item_id = $1', [itemId], db);
    const check = async (batch: string, itemId: string, why: string, when: string, result: 'passed' | 'failed' | 'open') => {
      const q = await get(`INSERT INTO inspections (batch_id, why, status, note, decided_by, decided_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [batch, why, result, result === 'failed' ? 'Too dark' : null, result === 'open' ? null : quality, result === 'open' ? null : when, when]);
      if (result === 'open') return;
      for (const c of await limits(itemId)) {
        const good = c.min !== null && c.max !== null ? (Number(c.min) + Number(c.max)) / 2 : c.min !== null ? Number(c.min) * 2 : Number(c.max) / 2;
        const value = result === 'failed' ? Number(c.min ?? 0) * 0.9 : good;
        await db.query('INSERT INTO inspection_results VALUES ($1,$2,$3,$4,$5,$6,$7)', [q.id, c.name, c.unit, c.min, c.max, value.toFixed(3), result === 'passed']);
      }
      await db.query('UPDATE batches SET status = $2 WHERE id = $1', [batch, result === 'passed' ? 'released' : 'rejected']);
    };
    /** lines: sku, quantity in purchase units, bin, result of the check */
    const purchase = async (supplierId: string, warehouse: string, lines: [string, number][], o: { ago: number; status: string; promised?: number; expected?: number; note?: string }) => {
      const price = await rows('SELECT i.sku, x.item_id, x.unit, x.price, u.factor FROM supplier_items x JOIN items i ON i.id = x.item_id JOIN item_units u ON u.item_id = i.id AND u.unit = x.unit WHERE x.supplier_id = $1', [supplierId], db);
      const find = (sku: string) => price.find((p) => p.sku === sku)!;
      const total = lines.reduce((t, [sku, q]) => t + q * Number(find(sku).price), 0);
      const p = await get(
        `INSERT INTO purchase_orders (supplier_id, warehouse_id, status, total, expected_on, promised_on, note, created_by, approved_by, created_at) VALUES ($1,$2,$3,$4, ${day(o.expected ?? -o.ago + 7)}, ${o.promised === undefined ? 'NULL' : day(o.promised)}, $5,$6,$7,$8) RETURNING *`,
        [supplierId, warehouse, o.status, total, o.note ?? null, buyer, o.status === 'waiting' ? null : total > 50_000 ? finance : buyer, at(o.ago)]);
      for (const [sku, q] of lines) { const x = find(sku); await db.query('INSERT INTO purchase_lines (purchase_order_id, item_id, qty, unit, factor, price, base_qty) VALUES ($1,$2,$3,$4,$5,$6,$3::numeric * $5::numeric)', [p.id, x.item_id, q, x.unit, x.factor, x.price]); }
      if (o.status !== 'waiting') await db.query(`INSERT INTO jobs (kind, ref_id, status, attempts) VALUES ('supplier_order',$1,'done',1)`, [p.id]);
      if (o.status !== 'waiting') await db.query('INSERT INTO sandbox_supplier_orders VALUES ($1,$2)', [p.id, await ediMessage(p.id, db)]);
      return p;
    };
    let lot = 400;
    const receive = async (p: Row, ago: number, goods: [string, number, string, 'passed' | 'failed' | 'open'][]) => {
      const r = await get('INSERT INTO receipts (purchase_order_id, delivery_note, content_hash, received_by, at) VALUES ($1,$2,$3,$4,$5) RETURNING id', [p.id, `DN-${++lot}`, 'sample', keeper, at(ago)]);
      for (const [sku, q, binId, result] of goods) {
        const l = await get('SELECT l.*, l.factor * $3::numeric AS base FROM purchase_lines l WHERE l.purchase_order_id = $1 AND l.item_id = $2', [p.id, items[sku]!.id, q]);
        const b = await get('INSERT INTO batches (item_id, receipt_id, supplier_lot, expires_on, created_at) SELECT $1, $2, $3, $4::timestamptz::date + shelf_days, $4 FROM items WHERE id = $1 RETURNING id', [l.item_id, r.id, `L${++lot}`, at(ago)]);
        await post(db, { batch: b.id, bin: binId, qty: l.base, reason: 'receipt', ref: r.id, actor: keeper, at: at(ago) });
        await db.query('UPDATE purchase_lines SET received = received + $2 WHERE id = $1', [l.id, l.base]);
        await check(b.id, l.item_id, 'New goods', at(ago), result);
      }
    };
    /** Takes the oldest released stock. */
    const take = async (itemId: string, qty: number, reason: 'issue' | 'dispatch', ref: string, when: string) => {
      let need = Math.round(qty * 1000);
      for (const s of await rows(`SELECT s.batch_id, s.bin_id, s.qty FROM stock s JOIN batches b ON b.id = s.batch_id WHERE s.item_id = $1 AND s.warehouse_id = $2 AND s.qty > 0 AND b.status = 'released' ORDER BY b.created_at, b.code`, [itemId, w1], db)) {
        const part = Math.min(need, Math.round(Number(s.qty) * 1000));
        if (part > 0) await post(db, { batch: s.batch_id, bin: s.bin_id, qty: (-part / 1000).toFixed(3), reason, ref, actor: keeper, at: when });
        need -= part;
      }
      if (need > 0) throw new Error(`Sample data: not enough stock, ${need / 1000} missing`);
    };
    const work = async (sku: string, qty: number, lineId: string, due: number, status: string, ago: number, result?: { good: number; scrap: number; check: 'passed' | 'open' }) => {
      const w = await get(`INSERT INTO work_orders (item_id, bom_id, warehouse_id, line_id, qty, due_on, status, created_by, created_at) VALUES ($1,$2,$3,$4,$5, ${day(due)}, $6,$7,$8) RETURNING id`, [items[sku]!.id, boms[sku], w1, lineId, qty, status, planner, at(ago + 2)]);
      await db.query(`INSERT INTO work_materials (work_order_id, item_id, needed) SELECT $1, l.item_id, ceil($3::numeric * l.qty * (1 + l.scrap_percent / 100) * power(10::numeric, u.decimals)) / power(10::numeric, u.decimals) FROM bom_lines l JOIN items i ON i.id = l.item_id JOIN units u ON u.code = i.unit WHERE l.bom_id = $2`, [w.id, boms[sku], qty]);
      if (!result) return w.id as string;
      for (const m of await rows('SELECT item_id, needed FROM work_materials WHERE work_order_id = $1', [w.id], db)) { await take(m.item_id, Number(m.needed), 'issue', w.id, at(ago + 1)); await db.query('UPDATE work_materials SET issued = needed WHERE work_order_id = $1 AND item_id = $2', [w.id, m.item_id]); }
      const b = await get('INSERT INTO batches (item_id, work_order_id, created_at) VALUES ($1,$2,$3) RETURNING id', [items[sku]!.id, w.id, at(ago)]);
      await post(db, { batch: b.id, bin: f1, qty: String(result.good), reason: 'output', ref: w.id, actor: keeper, at: at(ago) });
      await check(b.id, items[sku]!.id, 'New production', at(ago), result.check);
      await db.query('INSERT INTO outputs (work_order_id, request_key, good, scrap, batch_id, actor_id, at) VALUES ($1,$2,$3,$4,$5,$6,$7)', [w.id, randomUUID(), result.good, result.scrap, b.id, keeper, at(ago)]);
      await db.query('UPDATE work_orders SET good = $2, scrap = $3 WHERE id = $1', [w.id, result.good, result.scrap]);
      return w.id as string;
    };
    let ref = 700;
    const order = async (customer: string, lines: [string, number][], due: number, sentAgo?: number) => {
      const o = await get(`INSERT INTO orders (customer, reference, address, warehouse_id, due_on, created_by, created_at) VALUES ($1,$2,$3,$4, ${day(due)}, $5, $6) RETURNING id`, [customer, `REF-${++ref}`, `${ref % 90} Sample Street, Mumbai`, w1, planner, at((sentAgo ?? 0) + 6)]);
      for (const [sku, q] of lines) await db.query('INSERT INTO order_lines VALUES ($1,$2,$3)', [o.id, items[sku]!.id, q]);
      if (sentAgo === undefined) return;
      for (const [sku, q] of lines) await take(items[sku]!.id, q, 'dispatch', o.id, at(sentAgo));
      const tracking = `TRKSAMPLE${ref}`;
      await db.query('INSERT INTO sandbox_shipments VALUES ($1,$2)', [o.id, tracking]);
      await db.query(`UPDATE orders SET status = 'delivered', tracking = $2, sent_at = $3, delivered_at = $3::timestamptz + interval '1 day' WHERE id = $1`, [o.id, tracking, at(sentAgo)]);
    };

    // ---- Nine weeks of work ----
    await receive(await purchase(metals, w1, [['TUBE-25', 11], ['PLATE-B', 12]], { ago: 76, status: 'received', promised: -69 }), 69, [['TUBE-25', 11, a1, 'passed'], ['PLATE-B', 12, a1, 'passed']]);
    await receive(await purchase(bright, w1, [['BULB-LED', 10], ['SWITCH-R', 6]], { ago: 75, status: 'received', promised: -69 }), 68, [['BULB-LED', 10, a2, 'passed'], ['SWITCH-R', 6, a2, 'passed']]);
    await receive(await purchase(wire, w1, [['CABLE-2C', 8], ['PAINT-BLK', 6]], { ago: 79, status: 'received', promised: -70 }), 67, [['CABLE-2C', 8, a3, 'passed'], ['PAINT-BLK', 6, a3, 'passed']]);
    await receive(await purchase(pack, w1, [['CARTON-M', 16]], { ago: 73, status: 'received', promised: -69 }), 69, [['CARTON-M', 16, a2, 'passed']]);
    const shops = ['Home Style Stores', 'City Lights', 'Nova Hotels'];
    for (let week = 9; week >= 1; week--) {
      const d = week * 7;
      if (week === 5) {
        await receive(await purchase(metals, w1, [['TUBE-25', 8], ['PLATE-B', 7]], { ago: 46, status: 'received', promised: -39 }), 39, [['TUBE-25', 8, a1, 'passed'], ['PLATE-B', 7, a1, 'passed']]);
        await receive(await purchase(bright, w1, [['BULB-LED', 7], ['SWITCH-R', 2]], { ago: 46, status: 'received', promised: -41 }), 38, [['BULB-LED', 6, a2, 'passed'], ['SWITCH-R', 2, a2, 'passed'], ['BULB-LED', 1, a2, 'failed']]);
        await receive(await purchase(wire, w1, [['CABLE-2C', 6], ['PAINT-BLK', 3]], { ago: 48, status: 'received', promised: -38 }), 38, [['CABLE-2C', 6, a3, 'passed'], ['PAINT-BLK', 3, a3, 'passed']]);
        await receive(await purchase(pack, w1, [['CARTON-M', 10]], { ago: 44, status: 'received', promised: -40 }), 40, [['CARTON-M', 10, a2, 'passed']]);
      }
      const bad = week % 3 === 0 ? 2 : week % 2;
      await work('STAND', 72, paintShop, -d, 'done', d + 1, { good: 72 - bad, scrap: bad, check: 'passed' });
      await work('LAMP-DESK', 40, assembly, -d, 'done', d, { good: 40 - (week % 2), scrap: week % 2, check: 'passed' });
      await work('LAMP-FLOOR', 15, assembly, -d, 'done', d, { good: 15 - (week === 4 ? 2 : 0), scrap: week === 4 ? 2 : 0, check: 'passed' });
      await order(shops[week % 3]!, [['LAMP-DESK', 33 + (week % 4) * 2], ['LAMP-FLOOR', 12 + (week % 3)]], week === 4 || week === 7 ? -d - 1 : -d + 2, d - 0.5);
    }

    // ---- What happens now ----
    await work('STAND', 40, paintShop, 1, 'in_progress', 0, { good: 25, scrap: 1, check: 'open' });
    await work('LAMP-DESK', 100, assembly, 4, 'planned', 0); // These two want the same bulbs,
    await work('LAMP-FLOOR', 40, assembly, 5, 'planned', 0); // and there are not enough for both.
    await order('City Lights', [['LAMP-DESK', 15], ['LAMP-FLOOR', 5]], 1);
    await order('Nova Hotels', [['LAMP-DESK', 90]], 8);
    await order('Home Style Stores', [['LAMP-DESK', 40], ['LAMP-FLOOR', 45]], 12);
    await receive(await purchase(pack, w1, [['CARTON-M', 4]], { ago: 5, status: 'received', promised: -1 }), 1, [['CARTON-M', 4, a2, 'open']]);
    await purchase(bright, w1, [['BULB-LED', 6]], { ago: 1, status: 'sent', expected: 6 });
    await purchase(wire, w1, [['PAINT-BLK', 4]], { ago: 12, status: 'confirmed', expected: -2, promised: -1 });
    await purchase(metals, w1, [['TUBE-25', 6], ['PLATE-B', 6]], { ago: 0, status: 'waiting', expected: 7, note: 'For the January orders' });
    await receive(await purchase(bright, w2, [['BULB-LED', 2]], { ago: 20, status: 'received', promised: -14 }), 14, [['BULB-LED', 2, n1, 'passed']]);
    for (const [lineId, reason, ago, hours] of [[assembly, 'Machine problem', 40, 3.5], [assembly, 'No material', 26, 5], [paintShop, 'Cleaning', 19, 1.5], [assembly, 'Power cut', 12, 2], [paintShop, 'Machine problem', 6, 4]] as const) {
      await db.query(`INSERT INTO downtimes (line_id, reason, started_at, ended_at, created_by) VALUES ($1,$2,$3, $3::timestamptz + $4 * interval '1 hour', $5)`, [lineId, reason, at(ago), hours, planner]);
    }
  });
  log({ msg: 'demo data added' });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { migrate } = await import('./migrate.js');
  await migrate();
  await seed();
  await pool.end();
}
