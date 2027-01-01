import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import { z } from 'zod';
import { authRouter } from './auth.js';
import { config } from './config.js';
import { log, one } from './db.js';
import { AppError } from './http.js';
import { planning } from './planning-client.js';
import { itemsRouter } from './modules/items.js';
import { jobsRouter } from './modules/jobs.js';
import { notifyRouter } from './modules/notify.js';
import { ordersRouter } from './modules/orders.js';
import { peopleRouter } from './modules/people.js';
import { productionRouter } from './modules/production.js';
import { purchasingRouter } from './modules/purchasing.js';
import { qualityRouter } from './modules/quality.js';
import { reportsRouter } from './modules/reports.js';
import { stockRouter } from './modules/stock.js';
import { openapi } from './openapi.js';

declare module 'http' {
  interface IncomingMessage { rawBody?: Buffer }
}

const stats = { requests: 0, errors: 0, totalMs: 0 };

const onError: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  let known: AppError;
  let fields: unknown;
  if (err instanceof AppError) known = err;
  else if (err instanceof z.ZodError) {
    known = new AppError(400, 'INVALID_INPUT', 'Please check the highlighted fields');
    fields = Object.fromEntries(err.issues.map((i) => [i.path.join('.') || 'body', i.message]));
  } else if (err.type === 'entity.too.large') known = new AppError(413, 'TOO_LARGE', 'The data is too large');
  else if (err.type === 'entity.parse.failed') known = new AppError(400, 'INVALID_JSON', 'The request is not valid JSON');
  else {
    log({ level: 'error', msg: 'unexpected error', requestId: req.id, error: err.stack });
    known = new AppError(500, 'INTERNAL', 'Something went wrong. Please try again.');
  }
  res.status(known.status).json({ error: { code: known.code, message: known.message, ...(fields ? { fields } : {}), requestId: req.id } });
};

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    const given = req.headers['x-request-id'];
    req.id = typeof given === 'string' && /^[\w-]{8,64}$/.test(given) ? given : randomUUID();
    res.setHeader('x-request-id', req.id);
    const started = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - started;
      stats.requests++; stats.totalMs += ms;
      if (res.statusCode >= 500) stats.errors++;
      // Only the path is logged, never the body or the query text.
      if (req.originalUrl.startsWith('/api')) log({ requestId: req.id, method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ms, userId: req.user?.id });
    });
    next();
  });
  app.use(helmet({
    strictTransportSecurity: config.COOKIE_SECURE,
    contentSecurityPolicy: {
      directives: {
        // Next.js static pages carry small inline scripts, so inline is allowed here.
        scriptSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        upgradeInsecureRequests: null,
      },
    },
  }));
  app.use(express.json({ limit: '300kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use(cookieParser());

  app.get('/health', (_req, res) => { res.json({ status: 'ok' }); });
  app.get('/ready', async (_req, res) => {
    const [db, more] = await Promise.allSettled([one('SELECT 1'), planning('/ready', { timeoutMs: 2000 })]);
    const state = (r: PromiseSettledResult<unknown>) => (r.status === 'fulfilled' ? 'ok' : 'down');
    res.status(db.status === 'fulfilled' ? 200 : 503).json({ database: state(db), planning: state(more) });
  });
  app.get('/metrics', async (_req, res) => {
    const q = await one(`SELECT (SELECT count(*)::int FROM notifications WHERE status = 'pending') AS pending, (SELECT count(*)::int FROM notifications WHERE status = 'failed') AS failed,
      (SELECT count(*)::int FROM jobs WHERE status = 'failed') AS jobs_failed, (SELECT count(*)::int FROM jobs WHERE status = 'waiting') AS jobs_waiting,
      (SELECT count(*)::int FROM inspections WHERE status = 'open') AS checks_open, (SELECT count(*)::int FROM work_orders WHERE status = 'planned' AND due_on < today()) AS work_late,
      (SELECT count(*)::int FROM purchase_orders WHERE status IN ('sent','confirmed','partly') AND coalesce(promised_on, expected_on) < today()) AS deliveries_late`);
    res.type('text/plain').send([
      `supplysphere_requests_total ${stats.requests}`, `supplysphere_errors_total ${stats.errors}`, `supplysphere_request_ms_sum ${stats.totalMs}`,
      `supplysphere_messages_pending ${q!.pending}`, `supplysphere_messages_failed ${q!.failed}`,
      `supplysphere_jobs_failed ${q!.jobs_failed}`, `supplysphere_jobs_waiting ${q!.jobs_waiting}`, `supplysphere_checks_open ${q!.checks_open}`,
      `supplysphere_planned_work_late ${q!.work_late}`, `supplysphere_deliveries_late ${q!.deliveries_late}`,
    ].join('\n') + '\n');
  });

  const v1 = express.Router();
  v1.use('/auth', authRouter);
  for (const router of [itemsRouter, stockRouter, purchasingRouter, productionRouter, qualityRouter, ordersRouter, reportsRouter, jobsRouter, peopleRouter, notifyRouter]) v1.use(router);
  v1.use(() => { throw new AppError(404, 'NOT_FOUND', 'There is no such address'); });
  app.use('/api/v1', v1);

  const spec = openapi();
  app.get('/openapi.json', (_req, res) => { res.json(spec); });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(spec, { customSiteTitle: 'SupplySphere API' }));

  const web = resolve(config.WEB_DIR);
  if (existsSync(web)) {
    // The build makes both "stock.html" and a "stock" folder, so page addresses are matched first.
    app.get(/^\/([a-z-]+)\/?$/, (req, res, next) => {
      const page = resolve(web, `${req.params[0]}.html`);
      if (existsSync(page)) res.sendFile(page);
      else next();
    });
    app.use(express.static(web, { redirect: false }));
    app.use((_req, res) => { res.status(404).sendFile(resolve(web, '404.html')); });
  }
  app.use(onError);
  return app;
}
