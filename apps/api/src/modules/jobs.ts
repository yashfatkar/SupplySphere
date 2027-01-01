import { Router } from 'express';
import { need } from '../auth.js';
import { type Db, log, one, rows } from '../db.js';
import { audit, id, notFound } from '../http.js';
import { MAX_ATTEMPTS } from './notify.js';
import { sendToSupplier } from './purchasing.js';
import { bookCarrier } from './orders.js';

type Kind = 'supplier_order' | 'shipment';
/** Saved together with the decision, so nothing is lost. The same job twice stays one job. */
export const addJob = (db: Db, kind: Kind, refId: string) => db.query('INSERT INTO jobs (kind, ref_id) VALUES ($1,$2) ON CONFLICT (kind, ref_id) DO NOTHING', [kind, refId]);

/** Does the waiting jobs. Both kinds are safe to do twice, because the other side knows the order by its id. */
export async function runJobs() {
  // Each job is taken for one minute. If the worker stops, the job comes back by itself.
  const due = await rows(`UPDATE jobs SET attempts = attempts + 1, next_attempt_at = now() + interval '1 minute'
    WHERE id IN (SELECT id FROM jobs WHERE status = 'waiting' AND next_attempt_at <= now() ORDER BY created_at LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING *`);
  for (const j of due) {
    try {
      await (j.kind === 'supplier_order' ? sendToSupplier : bookCarrier)(j.ref_id);
      await rows(`UPDATE jobs SET status = 'done', last_error = NULL WHERE id = $1`, [j.id]);
    } catch (err) {
      log({ level: 'error', msg: 'job failed', job: j.id, kind: j.kind, attempt: j.attempts, error: (err as Error).message });
      await rows(`UPDATE jobs SET status = CASE WHEN attempts >= $3 THEN 'failed' ELSE 'waiting' END, last_error = $2, next_attempt_at = now() + interval '5 seconds' * power(2, attempts) WHERE id = $1`, [j.id, (err as Error).message.slice(0, 300), MAX_ATTEMPTS]);
    }
  }
  return due.length;
}

export const jobsRouter = Router()
  .get('/jobs/failed', need('admin', 'buyer'), async (_req, res) => {
    res.json({ data: await rows(`SELECT j.id, j.kind, j.attempts, j.last_error, j.created_at, coalesce(p.code, o.code) AS code, p.id AS purchase_id, o.id AS order_id FROM jobs j LEFT JOIN purchase_orders p ON p.id = j.ref_id LEFT JOIN orders o ON o.id = j.ref_id WHERE j.status = 'failed' ORDER BY j.created_at LIMIT 100`) });
  })
  .post('/jobs/:id/retry', need('admin', 'buyer'), async (req, res) => {
    const j = await one(`UPDATE jobs SET status = 'waiting', attempts = 0, next_attempt_at = now() WHERE id = $1 AND status = 'failed' RETURNING id, status`, [id.parse(req.params.id)]);
    if (!j) throw notFound('Failed job');
    await audit(req, 'job.retry', j.id);
    res.json(j);
  });
