import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { sign } from '../src/crypto.js';
import { one, rows } from '../src/db.js';
import { app, as, clean, delivery, item, jobs, onTheWay, reset, soon, warehouse } from './helpers.js';

beforeEach(reset);

describe('purchasing', () => {
  it('takes prices from the agreement, converts units, and refuses what does not fit', async () => {
    const buyer = await as('buyer');
    const supplier = (await one(`SELECT id FROM suppliers WHERE name = 'Bright Bulbs'`))!.id;
    const body = (qty: number, more = {}) => ({ supplierId: supplier, warehouseId: '', lines: [{ itemId: '', qty, ...more }] });
    const send = async (qty: number, sku = 'BULB-LED', more = {}) => { const b = body(qty, more); b.warehouseId = await warehouse('PUN-1'); b.lines[0]!.itemId = (await item(sku)).id; return buyer.post('/purchase-orders', b); };
    const ok = await send(3, 'BULB-LED', { price: 1 }); // a price from the browser changes nothing
    expect(ok.status).toBe(201);
    const po = (await buyer.get(`/purchase-orders/${ok.body.id}`)).body;
    expect(po).toMatchObject({ total: '13500.00', status: 'approved' });
    expect(po.lines[0]).toMatchObject({ unit: 'box', qty: '3.000', base_qty: '150.000' });
    expect((await send(1)).body.error.message).toContain('smallest order is 2 box');
    expect((await send(2.005)).body.error.message).toContain('not a whole number');
    expect((await send(1, 'TUBE-25')).body.error.message).toContain('does not sell');
  });

  it('needs finance above the limit, and never lets a limit be passed', async () => {
    const [buyer, finance] = [await as('buyer'), await as('finance')];
    const waiting = (await one(`SELECT * FROM purchase_orders WHERE status = 'waiting'`))!;
    expect(Number(waiting.total)).toBeGreaterThan(50_000);
    await buyer.post(`/purchase-orders/${waiting.id}/decision`, { approve: true }).expect(403);
    await rows(`UPDATE users SET approval_limit = 1000 WHERE email = 'finance@demo.test'`);
    expect((await finance.post(`/purchase-orders/${waiting.id}/decision`, { approve: true }).expect(403)).body.error.code).toBe('ABOVE_LIMIT');
    await rows(`UPDATE users SET approval_limit = 500000 WHERE email = 'finance@demo.test'`);
    const both = await Promise.all([finance.post(`/purchase-orders/${waiting.id}/decision`, { approve: true }), finance.post(`/purchase-orders/${waiting.id}/decision`, { approve: false })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('sends an approved order once, and keeps it while the supplier system is down', async () => {
    config.SUPPLIER_FAIL = true;
    const po = await onTheWay('BULB-LED', 'Bright Bulbs', 2).finally(() => { config.SUPPLIER_FAIL = false; });
    expect(po).toMatchObject({ status: 'approved', job: { status: 'waiting', attempts: 1 } });
    await rows(`UPDATE jobs SET next_attempt_at = now() WHERE status = 'waiting'`);
    await jobs(); await jobs();
    expect((await one('SELECT status FROM purchase_orders WHERE id = $1', [po.id]))!.status).toBe('sent');
    const messages = await rows('SELECT message FROM sandbox_supplier_orders WHERE purchase_order_id = $1', [po.id]);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.message).toContain('LIN|1|BULB-LED|2|box|4500.00');
  });

  it('takes answers of a supplier only with a good signature, and only once', async () => {
    const po = await onTheWay('BULB-LED', 'Bright Bulbs', 2);
    const body = JSON.stringify({ eventId: 'event-0001', order: po.code, answer: 'confirmed', promisedOn: await soon(9) });
    const send = (signature: string, text = body) => request(app).post('/api/v1/webhooks/suppliers').set('content-type', 'application/json').set('x-signature', signature).send(text);
    await send('wrong').expect(401);
    await send(sign(body), body.replace('confirmed', 'declined ')).expect(401);
    expect((await send(sign(body)).expect(200)).body.result).toBe('done');
    expect((await send(sign(body)).expect(200)).body.result).toBe('duplicate');
    expect(await one('SELECT status, promised_on FROM purchase_orders WHERE id = $1', [po.id])).toMatchObject({ status: 'confirmed', promised_on: await soon(9) });
  });

  it('shows a supplier only their own orders', async () => {
    const [bright, metro] = [await as('supplier'), await as('supplier2')];
    const po = await onTheWay('BULB-LED', 'Bright Bulbs', 2);
    await bright.get(`/purchase-orders/${po.id}`).expect(200);
    await metro.get(`/purchase-orders/${po.id}`).expect(404);
    await metro.post(`/purchase-orders/${po.id}/answer`, { answer: 'declined' }).expect(404);
    expect((await metro.get('/purchase-orders')).body.data.every((p: any) => p.supplier === 'Metro Metals' && p.status !== 'waiting')).toBe(true);
    for (const path of ['/stock', '/work-orders', '/orders', '/items', '/reports', '/inspections']) await bright.get(path).expect(403);
  });
});

describe('goods receipt', () => {
  it('books the same delivery note once, even when it is sent five times together', async () => {
    const keeper = await as('warehouse');
    const po = await onTheWay('BULB-LED', 'Bright Bulbs', 3);
    const body = await delivery(po, 2);
    const all = await Promise.all(Array.from({ length: 5 }, () => keeper.post(`/purchase-orders/${po.id}/receipts`, body)));
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(all.map((r) => r.body.code)).size).toBe(1);
    const [l] = await rows('SELECT base_qty, received FROM purchase_lines WHERE purchase_order_id = $1', [po.id]);
    expect(l).toEqual({ base_qty: '150.000', received: '100.000' }); // 2 boxes of 50
    await keeper.post(`/purchase-orders/${po.id}/receipts`, await delivery(po, 1)).expect(409); // the same note with other numbers
    expect(await clean()).toEqual([]);
  });

  it('never books more than was ordered, also with two different notes at once', async () => {
    const keeper = await as('warehouse');
    const po = await onTheWay('BULB-LED', 'Bright Bulbs', 3);
    const two = await Promise.all([keeper.post(`/purchase-orders/${po.id}/receipts`, await delivery(po, 2, 'DN-A')), keeper.post(`/purchase-orders/${po.id}/receipts`, await delivery(po, 2, 'DN-B'))]);
    expect(two.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(two.find((r) => r.status === 409)!.body.error.message).toContain('only 1 box are still open');
    await keeper.post(`/purchase-orders/${po.id}/receipts`, await delivery(po, 1, 'DN-C')).expect(201);
    expect((await keeper.get(`/purchase-orders/${po.id}`)).body.status).toBe('received');
  });

  it('puts new goods on hold, so nobody can use them before quality has checked them', async () => {
    const [keeper, other] = [await as('warehouse'), await as('warehouse2')];
    const po = await onTheWay('BULB-LED', 'Bright Bulbs', 2);
    await other.post(`/purchase-orders/${po.id}/receipts`, await delivery(po, 2)).expect(404); // another warehouse
    await keeper.post(`/purchase-orders/${po.id}/receipts`, await delivery(po, 2)).expect(201);
    const batch = (await one(`SELECT b.* FROM batches b JOIN receipts r ON r.id = b.receipt_id WHERE r.purchase_order_id = $1`, [po.id]))!;
    expect(batch.status).toBe('hold');
    const stock = (await keeper.get('/stock?search=BULB')).body.data[0];
    expect(stock).toMatchObject({ free: '170.000', hold: '100.000' });
  });
});
