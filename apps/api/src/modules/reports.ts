import { Router } from 'express';
import { z } from 'zod';
import { need } from '../auth.js';
import { cached } from '../cache.js';
import { one, rows } from '../db.js';
import { id } from '../http.js';
import { planning } from '../planning-client.js';
import { checkWarehouse, inMyWarehouse } from './stock.js';

const Where = z.object({ warehouseId: id });
export const reportsRouter = Router()
  /** What to buy and make. It is only advice: nothing is ordered until a person clicks. */
  .get('/plan', need('planner', 'buyer', 'admin'), async (req, res) => {
    const { warehouseId } = Where.parse(req.query);
    await checkWarehouse(req.user, warehouseId);
    const [advice, outlook] = await Promise.all([planning(`/plan?warehouse_id=${warehouseId}`, { requestId: req.id, timeoutMs: 15_000 }), planning<object>(`/outlook?warehouse_id=${warehouseId}`, { requestId: req.id })]);
    res.json({ advice, ...outlook });
  })
  .get('/reports', need('finance', 'planner', 'buyer', 'admin'), async (req, res) => {
    const f = z.object({ days: z.coerce.number().int().min(1).max(365).default(90), warehouseId: id.optional() }).parse(req.query);
    let warehouse = f.warehouseId;
    if (req.user.role === 'planner' && !warehouse) warehouse = (await one('SELECT warehouse_id FROM user_warehouses WHERE user_id = $1 ORDER BY 1 LIMIT 1', [req.user.id]))?.warehouse_id ?? '00000000-0000-0000-0000-000000000000';
    else if (warehouse) await checkWarehouse(req.user, warehouse);
    // The rights were checked above, so people with the same rights may share one result for 20 seconds.
    res.json(await cached(`reports:${f.days}:${warehouse ?? 'all'}`, 20, () => planning(`/analytics?days=${f.days}${warehouse ? `&warehouse_id=${warehouse}` : ''}`, { requestId: req.id })));
  })
  /** Small numbers for the start page: what waits for this person. */
  .get('/today', need(), async (req, res) => {
    const u = req.user;
    const n = async (sql: string, column?: string) => { const p: unknown[] = []; const where = column ? ` AND ${inMyWarehouse(u, p, column)}` : ''; return (await rows(`${sql}${where}`, p))[0]!.n as number; };
    const all: Record<string, () => Promise<number>> = {
      approvals: () => n(`SELECT count(*)::int AS n FROM purchase_orders WHERE status = 'waiting'`), corrections: () => n(`SELECT count(*)::int AS n FROM adjustments WHERE status = 'waiting'`),
      lateDeliveries: () => n(`SELECT count(*)::int AS n FROM purchase_orders p WHERE p.status IN ('sent','confirmed','partly') AND coalesce(p.promised_on, p.expected_on) < today()`, 'p.warehouse_id'),
      deliveries: () => n(`SELECT count(*)::int AS n FROM purchase_orders p WHERE p.status IN ('sent','confirmed','partly')`, 'p.warehouse_id'),
      checks: () => n(`SELECT count(DISTINCT q.id)::int AS n FROM inspections q JOIN stock_ledger l ON l.batch_id = q.batch_id WHERE q.status = 'open'`, 'l.warehouse_id'),
      toRelease: () => n(`SELECT count(*)::int AS n FROM work_orders w WHERE w.status = 'planned'`, 'w.warehouse_id'), toIssue: () => n(`SELECT count(*)::int AS n FROM work_orders w WHERE w.status = 'released'`, 'w.warehouse_id'),
      running: () => n(`SELECT count(*)::int AS n FROM work_orders w WHERE w.status = 'in_progress'`, 'w.warehouse_id'), toPack: () => n(`SELECT count(*)::int AS n FROM orders o WHERE o.status = 'open'`, 'o.warehouse_id'),
      toSend: () => n(`SELECT count(*)::int AS n FROM orders o WHERE o.status = 'packed'`, 'o.warehouse_id'), lateOrders: () => n(`SELECT count(*)::int AS n FROM orders o WHERE o.status IN ('open','packed') AND o.due_on < today()`, 'o.warehouse_id'),
      stops: () => n(`SELECT count(*)::int AS n FROM downtimes d JOIN lines l ON l.id = d.line_id WHERE d.ended_at IS NULL`, 'l.warehouse_id'), failedJobs: () => n(`SELECT count(*)::int AS n FROM jobs WHERE status = 'failed'`),
      toAnswer: async () => (await rows(`SELECT count(*)::int AS n FROM purchase_orders WHERE status = 'sent' AND supplier_id = $1`, [u.supplierId]))[0]!.n, toDeliver: async () => (await rows(`SELECT count(*)::int AS n FROM purchase_orders WHERE status IN ('confirmed','partly') AND supplier_id = $1`, [u.supplierId]))[0]!.n,
    };
    const show: Record<typeof u.role, string[]> = {
      buyer: ['approvals', 'lateDeliveries', 'deliveries', 'failedJobs'], supplier: ['toAnswer', 'toDeliver'], warehouse: ['deliveries', 'toIssue', 'toPack', 'toSend'], planner: ['toRelease', 'running', 'lateOrders', 'stops'],
      quality: ['checks'], finance: ['approvals', 'corrections', 'lateOrders', 'stops'], admin: ['failedJobs', 'lateDeliveries', 'lateOrders', 'checks', 'stops'],
    };
    res.json(Object.fromEntries(await Promise.all(show[u.role].map(async (k) => [k, await all[k]!()]))));
  });
