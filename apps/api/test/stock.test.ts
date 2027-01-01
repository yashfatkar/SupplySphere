import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { sign } from '../src/crypto.js';
import { one, pool, rows } from '../src/db.js';
import { app, as, binId, clean, item, jobs, newWork, planned, reset, soon, warehouse } from './helpers.js';

beforeEach(reset);
const stockOf = async (sku: string) => (await one(`SELECT s.batch_id, s.bin_id, s.qty, b.code FROM stock s JOIN items i ON i.id = s.item_id JOIN batches b ON b.id = s.batch_id JOIN warehouses w ON w.id = s.warehouse_id
  WHERE i.sku = $1 AND w.code = 'PUN-1' AND b.status = 'released' AND s.qty > 0 ORDER BY s.qty DESC LIMIT 1`, [sku]))!;
const orderOf = async (customer: string, status = 'open') => (await one('SELECT * FROM orders WHERE customer = $1 AND status = $2', [customer, status]))!;

describe('the stock ledger', () => {
  it('starts clean, and the database itself refuses wrong changes', async () => {
    expect(await clean()).toEqual([]);
    const s = await stockOf('BULB-LED');
    await expect(pool.query('UPDATE stock SET qty = qty + 5 WHERE batch_id = $1', [s.batch_id])).rejects.toThrow(/ledger/);
    await expect(pool.query('UPDATE stock_ledger SET qty = 1')).rejects.toThrow();
    await expect(pool.query('DELETE FROM stock_ledger')).rejects.toThrow();
    await expect(pool.query('UPDATE stock SET reserved = qty + 1 WHERE batch_id = $1', [s.batch_id])).rejects.toThrow(/never_over_reserved/);
    await expect(pool.query(`INSERT INTO stock_ledger (item_id, batch_id, warehouse_id, bin_id, qty, reason, ref_id) SELECT item_id, batch_id, warehouse_id, bin_id, -qty - 1, 'adjust', $2 FROM stock WHERE batch_id = $1`, [s.batch_id, randomUUID()])).rejects.toThrow(/never_below_zero/);
  });

  it('moves only free stock, also with five moves at once', async () => {
    const keeper = await as('warehouse');
    const s = await stockOf('SWITCH-R');
    const body = { batchId: s.batch_id, fromBinId: s.bin_id, toBinId: await binId('PUN-A3'), qty: Math.floor(Number(s.qty) / 2) };
    const all = await Promise.all(Array.from({ length: 5 }, () => keeper.post('/stock/move', body)));
    expect(all.filter((r) => r.status === 200)).toHaveLength(2);
    expect((await one('SELECT sum(qty) AS n FROM stock WHERE batch_id = $1', [s.batch_id]))!.n).toBe(s.qty);
    await keeper.post('/stock/move', { ...body, toBinId: await binId('NSK-A1'), qty: 1 }).expect(400); // a bin of another warehouse
    expect(await clean()).toEqual([]);
  });

  it('books a small difference at once, and asks finance for a big one', async () => {
    const [keeper, finance, other] = [await as('warehouse'), await as('finance'), await as('warehouse2')];
    const s = await stockOf('BULB-LED');
    const count = (n: number) => ({ batchId: s.batch_id, binId: s.bin_id, counted: Number(s.qty) - n, reason: 'Counted again' });
    await other.post('/stock/adjust', count(1)).expect(404);
    expect((await keeper.post('/stock/adjust', count(2)).expect(201)).body).toMatchObject({ status: 'booked', value: '184.00' });
    const big = (await keeper.post('/stock/adjust', count(42)).expect(201)).body;
    expect(big).toMatchObject({ status: 'waiting', qty: '-40.000' });
    await keeper.post(`/adjustments/${big.id}/decision`, { approve: true }).expect(403);
    const two = await Promise.all([finance.post(`/adjustments/${big.id}/decision`, { approve: true }), finance.post(`/adjustments/${big.id}/decision`, { approve: true })]);
    expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(Number((await one('SELECT qty FROM stock WHERE batch_id = $1 AND bin_id = $2', [s.batch_id, s.bin_id]))!.qty)).toBe(Number(s.qty) - 42);
    expect(await rows(`SELECT 1 FROM audit_log WHERE action LIKE 'stock.adjust%'`)).toHaveLength(3);
    expect(await clean()).toEqual([]);
  });

  it('shows each person only their own warehouse, and understands a scanned label', async () => {
    const [pune, nashik, buyer] = [await as('warehouse'), await as('warehouse2'), await as('buyer')];
    const places = async (who: typeof pune) => [...new Set((await who.get('/stock?pageSize=100')).body.data.map((s: any) => s.warehouse))].sort();
    expect([await places(pune), await places(nashik), await places(buyer)]).toEqual([['PUN-1'], ['NSK-1'], ['NSK-1', 'PUN-1']]);
    const s = await stockOf('BULB-LED');
    expect((await pune.get(`/scan/${s.code.toLowerCase()}`)).body).toMatchObject({ type: 'batch', id: s.batch_id });
    expect((await pune.get('/scan/PUN-A2')).body.inside.length).toBeGreaterThan(1);
    await nashik.get(`/scan/${s.code}`).expect(404);
    await nashik.get(`/batches/${s.batch_id}`).expect(404);
    expect((await pune.get('/stock.csv').expect(200)).text).toContain('BULB-LED');
  });
});

describe('quality', () => {
  const openCheck = async (sku: string) => (await one(`SELECT q.id, q.batch_id FROM inspections q JOIN batches b ON b.id = q.batch_id JOIN items i ON i.id = b.item_id WHERE q.status = 'open' AND i.sku = $1`, [sku]))!;

  it('decides by the numbers, not by the person', async () => {
    const [quality, keeper] = [await as('quality'), await as('warehouse')];
    const q = await openCheck('STAND');
    const checks = (await quality.get(`/inspections/${q.id}`)).body.checks;
    await keeper.post(`/inspections/${q.id}/result`, { values: [], looksGood: true }).expect(403);
    expect((await quality.post(`/inspections/${q.id}/result`, { values: [], looksGood: true }).expect(400)).body.error.message).toContain('Height');
    const r = (await quality.post(`/inspections/${q.id}/result`, { values: [{ checkId: checks[0].id, value: 43.001 }], looksGood: true }).expect(200)).body; // the limit is 43
    expect(r).toMatchObject({ status: 'failed', batch_status: 'rejected' });
    await quality.post(`/inspections/${q.id}/result`, { values: [{ checkId: checks[0].id, value: 42 }], looksGood: true }).expect(409);
  });

  it('stops a batch that is already reserved, and opens the packed order again', async () => {
    const [quality, planner, keeper] = [await as('quality'), await as('planner'), await as('warehouse')];
    const desk = await planned('LAMP-DESK');
    await planner.post(`/work-orders/${desk.id}/release`).expect(200);
    const bulb = (await one(`SELECT r.batch_id FROM reservations r JOIN items i ON i.id = r.item_id WHERE r.work_order_id = $1 AND i.sku = 'BULB-LED' ORDER BY r.qty DESC LIMIT 1`, [desk.id]))!.batch_id;
    expect((await quality.post(`/batches/${bulb}/hold`, { reason: 'Some bulbs flicker' }).expect(201)).body.work).toEqual([desk.code]);
    expect(await rows('SELECT 1 FROM reservations WHERE batch_id = $1', [bulb])).toEqual([]);
    expect((await planner.post(`/work-orders/${desk.id}/reserve`).expect(200)).body.missing[0]).toMatchObject({ name: 'LED bulb' });

    const order = await orderOf('City Lights');
    await keeper.post(`/orders/${order.id}/pack`).expect(200);
    const lamp = (await one('SELECT batch_id FROM reservations WHERE order_id = $1 LIMIT 1', [order.id]))!.batch_id;
    await quality.post(`/batches/${lamp}/hold`, { reason: 'Loose screw' }).expect(201);
    expect(await one('SELECT status FROM orders WHERE id = $1', [order.id])).toEqual({ status: 'open' });
    expect(await rows('SELECT 1 FROM reservations WHERE order_id = $1', [order.id])).toEqual([]);
    expect(await clean()).toEqual([]);
  });

  it('never leaves a stopped batch reserved, when the stop and the release come together', async () => {
    const [quality, planner] = [await as('quality'), await as('planner')];
    const s = await stockOf('BULB-LED');
    const work = []; for (let i = 0; i < 4; i++) work.push(await newWork(planner, 'LAMP-DESK', 10));
    await Promise.all([...work.map((w) => planner.post(`/work-orders/${w.id}/release`)), quality.post(`/batches/${s.batch_id}/hold`, { reason: 'Test' })]);
    expect(await rows(`SELECT 1 FROM reservations r JOIN batches b ON b.id = r.batch_id WHERE b.status <> 'released'`)).toEqual([]);
    expect(await clean()).toEqual([]);
  });
});

describe('dispatch', () => {
  it('packs released goods once, waits for the carrier, and sends once', async () => {
    const keeper = await as('warehouse');
    const order = await orderOf('City Lights');
    config.CARRIER_FAIL = true;
    await keeper.post(`/orders/${order.id}/pack`).expect(200);
    await jobs();
    config.CARRIER_FAIL = false;
    expect((await keeper.post(`/orders/${order.id}/send`).expect(409)).body.error.message).toContain('carrier');
    await rows('UPDATE jobs SET next_attempt_at = now()');
    await jobs();
    const two = await Promise.all([keeper.post(`/orders/${order.id}/send`), keeper.post(`/orders/${order.id}/send`)]);
    expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
    const sent = (await keeper.get(`/orders/${order.id}`)).body;
    expect(sent.sent.reduce((n: number, s: any) => n + Number(s.qty), 0)).toBe(20);
    const body = JSON.stringify({ eventId: 'carrier-0001', tracking: sent.tracking, status: 'delivered' });
    const post = (signature: string) => request(app).post('/api/v1/webhooks/carrier').set('content-type', 'application/json').set('x-signature', signature).send(body);
    await post('bad').expect(401);
    expect((await post(sign(body)).expect(200)).body.result).toBe('done');
    expect((await post(sign(body)).expect(200)).body.result).toBe('duplicate');
    expect((await keeper.get(`/orders/${order.id}`)).body.status).toBe('delivered');
    expect(await clean()).toEqual([]);
  });

  it('does not pack an order when goods are missing', async () => {
    const keeper = await as('warehouse');
    const order = await orderOf('Nova Hotels');
    expect((await keeper.post(`/orders/${order.id}/pack`).expect(409)).body.error.message).toContain('Desk lamp (32 of 90 pc)');
    expect(await clean()).toEqual([]);
  });

  it('imports a file completely or not at all, and knows orders that came before', async () => {
    const planner = await as('planner');
    const [wid, day] = [await warehouse('PUN-1'), await soon(10)];
    const head = 'customer,reference,address,sku,qty,due_on\r\n';
    const send = (text: string) => planner.agent.post(`/api/v1/orders/import?warehouseId=${wid}`).set('authorization', `Bearer ${planner.token}`).set('content-type', 'text/csv').send(text);
    const good = `"Shah, Sons",A-1,"1 Main Road, Pune",LAMP-DESK,5,${day}\r\n"Shah, Sons",A-1,"1 Main Road, Pune",LAMP-FLOOR,2,${day}\r\n`;
    const bad = await send(`${head}${good}X,A-2,Road,NO-SKU,5,${day}\r\nX,A-3,Road,LAMP-DESK,1.5,${day}\r\nX,A-4,Road,LAMP-DESK,5,31.12.2026\r\n`).expect(422);
    expect(bad.body.error.problems.map((p: any) => p.line)).toEqual([4, 5, 6]);
    expect(await one(`SELECT 1 FROM orders WHERE customer = 'Shah, Sons'`)).toBeUndefined();
    expect((await send(head + good).expect(201)).body).toMatchObject({ known: 0 });
    expect((await send(head + good).expect(201)).body).toEqual({ made: [], known: 1 });
    expect(await rows(`SELECT l.qty FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.customer = 'Shah, Sons'`)).toHaveLength(2);
    await send('a,b\r\n1,2').expect(400);
  });
});

describe('planning, accounts and outages', () => {
  it('gives advice and reports from the Python service', async () => {
    const [planner, finance] = [await as('planner'), await as('finance')];
    const plan = (await planner.get(`/plan?warehouseId=${await warehouse('PUN-1')}`).expect(200)).body;
    expect(plan.advice.filter((a: any) => a.sku === 'BULB-LED').length).toBeGreaterThan(0);
    expect(new Set(plan.advice.map((a: any) => a.action)).size).toBeGreaterThan(1);
    expect(plan.advice.every((a: any) => a.reason.length > 3)).toBe(true);
    await planner.get(`/plan?warehouseId=${await warehouse('NSK-1')}`).expect(404);
    const r = (await finance.get('/reports?days=90').expect(200)).body;
    expect(Number(r.now.stock_value)).toBeGreaterThan(50_000);
    expect(r.orders.sent).toBe(9);
    expect(r.suppliers.length).toBeGreaterThan(2);
  });

  it('keeps working without the Python service', async () => {
    const planner = await as('planner');
    const url = config.PLANNING_URL;
    config.PLANNING_URL = 'http://127.0.0.1:1';
    try {
      expect((await planner.get(`/plan?warehouseId=${await warehouse('PUN-1')}`).expect(503)).body.error.code).toBe('PLANNING_DOWN');
      await planner.post(`/work-orders/${(await planned('LAMP-DESK')).id}/release`).expect(200);
      expect((await request(app).get('/ready').expect(200)).body).toEqual({ database: 'ok', planning: 'down' });
    } finally { config.PLANNING_URL = url; }
  });

  it('locks each role out of the work of the others', async () => {
    const roles = ['buyer', 'supplier', 'warehouse', 'planner', 'quality', 'finance', 'admin'];
    const who = Object.fromEntries(await Promise.all(roles.map(async (r) => [r, await as(r)] as const)));
    const id = randomUUID();
    const allowed: [string, string[]][] = [
      ['/purchase-orders', ['buyer']], [`/purchase-orders/${id}/decision`, ['finance']], [`/purchase-orders/${id}/receipts`, ['warehouse']], [`/purchase-orders/${id}/answer`, ['supplier']], ['/work-orders', ['planner']], [`/work-orders/${id}/release`, ['planner']],
      [`/work-orders/${id}/issue`, ['warehouse']], [`/inspections/${id}/result`, ['quality']], [`/batches/${id}/hold`, ['quality']], [`/orders/${id}/send`, ['warehouse']], ['/stock/adjust', ['warehouse']], [`/adjustments/${id}/decision`, ['finance']], ['/admin/users', ['admin']],
    ];
    for (const [path, ok] of allowed) for (const r of roles) { const { status } = await who[r]!.post(path, {}); expect([path, r, status === 403]).toEqual([path, r, !ok.includes(r)]); }
    await request(app).get('/api/v1/stock').expect(401);
    for (const r of roles) await who[r]!.get('/today').expect(200);
  });

  it('opens every list, with and without a filter', async () => {
    const who = { buyer: await as('buyer'), admin: await as('admin'), planner: await as('planner') };
    for (const path of ['/work-orders', '/work-orders?status=done', '/orders', '/orders?status=open', '/inspections', '/inspections?status=open', '/batches', '/batches?status=hold', '/items', '/items?kind=raw', '/downtimes', '/stock?kind=raw', '/purchase-orders', '/purchase-orders?status=sent', '/notifications']) {
      const r = await who.planner.get(path).expect(200);
      if (path !== '/notifications') expect([path, r.body.data.length > 0]).toEqual([path, true]);
    }
    for (const path of ['/adjustments?status=waiting', '/adjustments', '/admin/users', '/admin/audit', '/jobs/failed', '/suppliers']) await who.admin.get(path).expect(200);
    expect((await who.planner.get('/work-orders?pageSize=3')).body.data.map((w: any) => w.status)).toEqual(['in_progress', 'planned', 'planned']);
  });

  it('adds an account with its warehouses, and a blocked person is out at once', async () => {
    const admin = await as('admin');
    const made = (await admin.post('/admin/users', { name: 'New Keeper', email: 'new@demo.test', password: 'Demo@1234', role: 'warehouse', warehouseIds: [await warehouse('NSK-1')] }).expect(201)).body;
    const fresh = await as('new');
    expect((await fresh.get('/warehouses')).body.data.map((w: any) => w.code)).toEqual(['NSK-1']);
    await admin.patch(`/admin/users/${made.id}`, { active: false }).expect(200);
    await fresh.get('/stock').expect(401);
  });

  it('keeps formulas out of the CSV file, and retries a failed job', async () => {
    const [admin, buyer] = [await as('admin'), await as('buyer')];
    await rows(`UPDATE items SET name = '=1+1' WHERE sku = 'BULB-LED'`);
    expect((await admin.get('/stock.csv')).text).toContain(`'=1+1`);
    const po = (await one(`SELECT ref_id FROM jobs WHERE kind = 'supplier_order' LIMIT 1`))!.ref_id;
    await rows(`UPDATE jobs SET status = 'failed', last_error = 'down' WHERE ref_id = $1`, [po]);
    const [failed] = (await buyer.get('/jobs/failed')).body.data;
    expect(failed.purchase_id).toBe(po);
    await admin.post(`/jobs/${failed.id}/retry`).expect(200);
    await jobs();
    expect((await admin.get('/jobs/failed')).body.data).toEqual([]);
    expect(await item('BULB-LED')).toBeTruthy();
  });
});
