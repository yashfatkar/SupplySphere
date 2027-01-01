import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { one, pool, rows } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { runJobs } from '../src/modules/jobs.js';
import { stockCheck } from '../src/modules/stock.js';
import { DEMO_PASSWORD, seed } from '../src/seed.js';

export const app = createApp();

/** Fresh demo data for each test. */
export async function reset() {
  await migrate();
  const tables = await rows(`SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename NOT IN ('migrations', 'units')`);
  await pool.query(`TRUNCATE ${tables.map((t) => t.tablename).join(',')} RESTART IDENTITY CASCADE`);
  await seed();
}

/** Signs in with a new "browser". */
export async function as(name: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ email: `${name}@demo.test`, password: DEMO_PASSWORD }).expect(200);
  const call = (method: 'get' | 'post' | 'put' | 'patch') => (path: string, body?: object) => {
    const r = agent[method](`/api/v1${path}`).set('authorization', `Bearer ${res.body.accessToken}`);
    return body ? r.send(body) : r;
  };
  return { user: res.body.user, agent, token: res.body.accessToken as string, get: call('get'), post: call('post'), put: call('put'), patch: call('patch') };
}
export type Client = Awaited<ReturnType<typeof as>>;

export const item = async (sku: string) => (await one('SELECT * FROM items WHERE sku = $1', [sku]))!;
export const binId = async (code: string) => (await one('SELECT id FROM bins WHERE code = $1', [code]))!.id as string;
export const warehouse = async (code: string) => (await one('SELECT id FROM warehouses WHERE code = $1', [code]))!.id as string;
export const planned = async (sku: string) => (await one(`SELECT w.* FROM work_orders w JOIN items i ON i.id = w.item_id WHERE i.sku = $1 AND w.status = 'planned'`, [sku]))!;
export const soon = async (days = 5) => (await one(`SELECT (today() + $1::int)::text AS d`, [days]))!.d as string;
/** The most important question after every test: do the stock, the ledger and the reservations agree? */
export const clean = async () => { const c = await stockCheck(); return [...c.balance, ...c.reserved]; };
export const jobs = async () => { while (await runJobs()); };

export async function newWork(who: Client, sku: string, qty: number) {
  const wid = await warehouse('PUN-1');
  const line = (await one(`SELECT id FROM lines WHERE warehouse_id = $1 AND name = 'Assembly line'`, [wid]))!.id;
  return (await who.post('/work-orders', { itemId: (await item(sku)).id, warehouseId: wid, lineId: line, qty, dueOn: await soon() }).expect(201)).body;
}
/** Buys something and brings it to the point where the truck arrives. */
export async function onTheWay(sku: string, supplier: string, qty: number) {
  const s = (await one('SELECT id FROM suppliers WHERE name = $1', [supplier]))!.id;
  const buyer = await as('buyer');
  const po = (await buyer.post('/purchase-orders', { supplierId: s, warehouseId: await warehouse('PUN-1'), lines: [{ itemId: (await item(sku)).id, qty }] }).expect(201)).body;
  await jobs();
  return (await buyer.get(`/purchase-orders/${po.id}`).expect(200)).body;
}
export const delivery = async (po: { lines: { id: string }[] }, qty: number, note = 'DN-TEST-1') => ({ deliveryNote: note, binId: await binId('PUN-A2'), lines: [{ lineId: po.lines[0]!.id, qty, supplierLot: 'LOT-TEST' }] });
/** Measures the middle of every limit, so the batch passes. */
export async function pass(batchId: string) {
  const q = await as('quality');
  const open = (await one(`SELECT id FROM inspections WHERE batch_id = $1 AND status = 'open'`, [batchId]))!.id;
  const seen = (await q.get(`/inspections/${open}`).expect(200)).body;
  const values = seen.checks.map((c: any) => ({ checkId: c.id, value: Number(c.min ?? c.max) }));
  return (await q.post(`/inspections/${open}/result`, { values, looksGood: true }).expect(200)).body;
}
export const key = () => randomUUID();
