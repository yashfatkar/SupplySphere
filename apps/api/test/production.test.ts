import { beforeEach, describe, expect, it } from 'vitest';
import { one, rows } from '../src/db.js';
import { as, binId, clean, item, key, newWork, pass, planned, reset } from './helpers.js';

beforeEach(reset);
const keptFor = async (workId: string) => Number((await one('SELECT coalesce(sum(qty), 0) AS n FROM reservations WHERE work_order_id = $1', [workId]))!.n);

describe('materials that two orders want', () => {
  it('gives the bulbs to one work order and nothing to the other, when both are released at the same moment', async () => {
    const planner = await as('planner');
    const [desk, floor] = [await planned('LAMP-DESK'), await planned('LAMP-FLOOR')]; // 100 and 80 bulbs, 170 are free
    const both = await Promise.all([planner.post(`/work-orders/${desk.id}/release`), planner.post(`/work-orders/${floor.id}/release`)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const no = both.find((r) => r.status === 409)!;
    expect(no.body.error).toMatchObject({ code: 'NOT_ENOUGH' });
    expect(no.body.error.message).toContain('LED bulb');
    const loser = both[0]!.status === 409 ? desk : floor;
    expect(await keptFor(loser.id)).toBe(0); // all or nothing
    expect(await clean()).toEqual([]);
  });

  it('never reserves more than there is, with twelve orders at once', async () => {
    const planner = await as('planner');
    const orders = [];
    for (let i = 0; i < 12; i++) orders.push(await newWork(planner, 'LAMP-DESK', 20)); // 8 x 20 = 160 bulbs, and only 144 stands
    const all = await Promise.all(orders.map((w) => planner.post(`/work-orders/${w.id}/release`)));
    expect(all.filter((r) => r.status === 200)).toHaveLength(7);
    expect(all.filter((r) => r.status === 409)).toHaveLength(5);
    expect(await rows('SELECT 1 FROM stock WHERE reserved > qty')).toEqual([]);
    expect(await clean()).toEqual([]);
  });

  it('uses only released batches, and the one that expires first', async () => {
    const planner = await as('planner');
    const work = await newWork(planner, 'STAND', 20);
    await planner.post(`/work-orders/${work.id}/release`).expect(200);
    const used = await rows('SELECT b.status, b.expires_on FROM reservations r JOIN batches b ON b.id = r.batch_id WHERE r.work_order_id = $1', [work.id]);
    expect(used.every((b) => b.status === 'released')).toBe(true);
    const paint = (await one(`SELECT min(b.expires_on)::text AS first, (SELECT min(x.expires_on)::text FROM reservations r JOIN batches x ON x.id = r.batch_id WHERE r.work_order_id = $1) AS used
      FROM batches b JOIN stock s ON s.batch_id = b.id JOIN items i ON i.id = b.item_id WHERE i.sku = 'PAINT-BLK' AND s.qty > 0`, [work.id]))!;
    expect(paint.used).toBe(paint.first);
  });
});

describe('a work order from start to end', () => {
  it('works out the needs with scrap, rounded up', async () => {
    const planner = await as('planner');
    const work = (await planner.get(`/work-orders/${(await newWork(planner, 'STAND', 7)).id}`)).body;
    expect(Object.fromEntries(work.materials.map((m: any) => [m.sku, m.needed]))).toEqual({ 'TUBE-25': '8.652', 'PLATE-B': '7.000', 'PAINT-BLK': '0.385' }); // 7 x 1.2 x 1.03, 7 x 1, 7 x 0.05 x 1.1
    const planA = await item('LAMP-DESK');
    await planner.post('/work-orders', { itemId: planA.id, warehouseId: work.warehouse_id, lineId: work.line_id, qty: 1.5, dueOn: work.due_on }).expect(400); // half a lamp
  });

  it('issues, makes, checks, and books the same click only once', async () => {
    const [planner, keeper] = [await as('planner'), await as('warehouse')];
    const work = await newWork(planner, 'LAMP-DESK', 10);
    const bin = await binId('PUN-F1');
    await keeper.post(`/work-orders/${work.id}/issue`, {}).expect(409); // not released
    await planner.post(`/work-orders/${work.id}/release`).expect(200);
    const bulb = (await planner.get(`/work-orders/${work.id}`)).body.kept.find((k: any) => k.qty === '10.000')!;
    await keeper.post(`/work-orders/${work.id}/issue`, { batchCode: 'NO-SUCH-BATCH' }).expect(409);
    await keeper.post(`/work-orders/${work.id}/issue`, { batchCode: bulb.batch, qty: 4 }).expect(200);
    await keeper.post(`/work-orders/${work.id}/issue`, { batchCode: bulb.batch, qty: 7 }).expect(409); // only 6 left
    expect((await keeper.post(`/work-orders/${work.id}/outputs`, { requestKey: key(), good: 5, scrap: 0, binId: bin }).expect(409)).body.error.message).toContain('First issue enough');
    await keeper.post(`/work-orders/${work.id}/issue`, {}).expect(200);
    const body = { requestKey: key(), good: 6, scrap: 1, binId: bin };
    const twice = await Promise.all([keeper.post(`/work-orders/${work.id}/outputs`, body), keeper.post(`/work-orders/${work.id}/outputs`, body)]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 201]);
    await keeper.post(`/work-orders/${work.id}/outputs`, { requestKey: key(), good: 4, scrap: 0, binId: bin }).expect(409); // 11 of 10
    const done = (await keeper.post(`/work-orders/${work.id}/outputs`, { requestKey: key(), good: 3, scrap: 0, binId: bin }).expect(201)).body;
    expect(done).toMatchObject({ status: 'done', good: '9.000', scrap: '1.000' });
    expect(await clean()).toEqual([]);
  });

  it('brings back unused material before it ends early, and gives reserved material free', async () => {
    const [planner, keeper] = [await as('planner'), await as('warehouse')];
    const work = await newWork(planner, 'LAMP-DESK', 10);
    await planner.post(`/work-orders/${work.id}/release`).expect(200);
    await keeper.post(`/work-orders/${work.id}/issue`, {}).expect(200);
    await keeper.post(`/work-orders/${work.id}/outputs`, { requestKey: key(), good: 8, scrap: 0, binId: await binId('PUN-F1') }).expect(201);
    expect((await planner.post(`/work-orders/${work.id}/finish`).expect(409)).body.error.message).toContain('unused');
    const used = (await planner.get(`/work-orders/${work.id}`)).body.used;
    const bin = await binId('PUN-A2');
    for (const u of used) {
      const qty = u.unit === 'pc' ? 2 : 3.672; // 2 of 10 lamps were not made
      if (Number(u.qty) < qty) continue;
      await keeper.post(`/work-orders/${work.id}/return`, { batchCode: u.batch, binId: bin, qty: Number((qty + 1).toFixed(3)) }).expect(409);
      await keeper.post(`/work-orders/${work.id}/return`, { batchCode: u.batch, binId: bin, qty }).expect(200);
    }
    await planner.post(`/work-orders/${work.id}/finish`).expect(200);
    expect(await clean()).toEqual([]);
    const other = await newWork(planner, 'LAMP-DESK', 50);
    await planner.post(`/work-orders/${other.id}/release`).expect(200);
    await planner.post(`/work-orders/${other.id}/cancel`).expect(200);
    expect(await keptFor(other.id)).toBe(0);
    expect(await clean()).toEqual([]);
  });
});

describe('bills of materials', () => {
  it('makes a new version, and old work orders keep their own', async () => {
    const planner = await as('planner');
    const [lamp, bulb, stand] = [await item('LAMP-DESK'), await item('BULB-LED'), await item('STAND')];
    const before = await newWork(planner, 'LAMP-DESK', 5);
    const v2 = (await planner.post(`/items/${lamp.id}/boms`, { minutes: 5, lines: [{ itemId: stand.id, qty: 1 }, { itemId: bulb.id, qty: 2 }] }).expect(201)).body;
    expect(v2).toMatchObject({ version: 2, status: 'draft' });
    await planner.post(`/boms/${v2.id}/activate`).expect(200);
    const after = await newWork(planner, 'LAMP-DESK', 5);
    const need = async (w: { id: string }) => (await one(`SELECT needed FROM work_materials WHERE work_order_id = $1 AND item_id = $2`, [w.id, bulb.id]))!.needed;
    expect([await need(before), await need(after)]).toEqual(['5.000', '10.000']);
    expect(await rows(`SELECT version, status FROM boms WHERE item_id = $1 ORDER BY 1`, [lamp.id])).toEqual([{ version: 1, status: 'retired' }, { version: 2, status: 'active' }]);
  });

  it('refuses a circle, a part without a recipe, and the same material twice', async () => {
    const planner = await as('planner');
    const [stand, bulb, raw] = [await item('STAND'), await item('BULB-LED'), await item('TUBE-25')];
    const part = (await planner.post('/items', { sku: 'ARM', name: 'Lamp arm', kind: 'part', unit: 'pc', cost: 10 }).expect(201)).body;
    const arm = (await planner.post(`/items/${part.id}/boms`, { minutes: 1, lines: [{ itemId: stand.id, qty: 1 }] }).expect(201)).body;
    const v2 = (await planner.post(`/items/${stand.id}/boms`, { minutes: 1, lines: [{ itemId: part.id, qty: 1 }] }).expect(201)).body;
    expect((await planner.post(`/boms/${v2.id}/activate`).expect(409)).body.error.message).toContain('First make');
    await planner.post(`/boms/${arm.id}/activate`).expect(200);
    expect((await planner.post(`/boms/${v2.id}/activate`).expect(409)).body.error.message).toContain('need itself');
    await planner.post(`/items/${raw.id}/boms`, { minutes: 1, lines: [{ itemId: bulb.id, qty: 1 }] }).expect(409);
    await planner.post(`/items/${stand.id}/boms`, { minutes: 1, lines: [{ itemId: raw.id, qty: 1 }, { itemId: raw.id, qty: 2 }] }).expect(400);
  });
});

it('follows a batch from the supplier to the customer', async () => {
  const [planner, keeper, quality] = [await as('planner'), await as('warehouse'), await as('quality')];
  const old = (await one(`SELECT b.id FROM batches b JOIN items i ON i.id = b.item_id WHERE i.sku = 'TUBE-25' ORDER BY b.created_at LIMIT 1`))!;
  const forward = (await quality.get(`/batches/${old.id}`).expect(200)).body;
  expect(new Set(forward.into.map((b: any) => b.sku))).toEqual(new Set(['STAND', 'LAMP-DESK', 'LAMP-FLOOR'])); // tube -> stand -> lamps
  expect(forward.customers.length).toBeGreaterThan(3);
  const work = await newWork(planner, 'LAMP-DESK', 5);
  await planner.post(`/work-orders/${work.id}/release`).expect(200);
  await keeper.post(`/work-orders/${work.id}/issue`, {}).expect(200);
  const made = (await keeper.post(`/work-orders/${work.id}/outputs`, { requestKey: key(), good: 5, scrap: 0, binId: await binId('PUN-F1') }).expect(201)).body;
  const batch = (await planner.get(`/work-orders/${made.id}`)).body.outputs[0].batch_id;
  await pass(batch);
  const back = (await quality.get(`/batches/${batch}`).expect(200)).body;
  expect(back.status).toBe('released');
  expect(new Set(back.from.map((b: any) => b.sku))).toEqual(new Set(['STAND', 'BULB-LED', 'CABLE-2C', 'SWITCH-R', 'CARTON-M', 'TUBE-25', 'PLATE-B', 'PAINT-BLK']));
  expect(back.from.find((b: any) => b.sku === 'PLATE-B')).toMatchObject({ level: 2, supplier: 'Metro Metals' });
});
