import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { type Request, type RequestHandler, type Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from './config.js';
import { one, rows } from './db.js';
import { AppError } from './http.js';

export type Role = 'buyer' | 'supplier' | 'warehouse' | 'planner' | 'quality' | 'finance' | 'admin';
export type User = { id: string; name: string; email: string; role: Role; supplierId: string | null; approvalLimit: string };

declare global {
  namespace Express {
    interface Request { id: string; user: User }
  }
}

const REFRESH_DAYS = 7;
const COOKIE = 'sp_refresh';
const hash = (v: string) => createHash('sha256').update(v).digest('hex');
const unauthorized = (message = 'Please sign in') => new AppError(401, 'UNAUTHORIZED', message);

const loadUser = (userId: string) =>
  one<User>('SELECT id, name, email, role, supplier_id AS "supplierId", approval_limit AS "approvalLimit" FROM users WHERE id = $1 AND active', [userId]);

/** Allows the request only for the listed roles. No roles listed = any signed-in user. */
export const need = (...roles: Role[]): RequestHandler => async (req, _res, next) => {
  const token = req.headers.authorization?.replace(/^Bearer /, '');
  let sub: string;
  try {
    sub = String(jwt.verify(token ?? '', config.JWT_SECRET, { algorithms: ['HS256'] }).sub);
  } catch {
    throw unauthorized();
  }
  // Read from the database each time, so a blocked user or changed role takes effect at once.
  const user = await loadUser(sub);
  if (!user) throw unauthorized();
  if (roles.length && !roles.includes(user.role)) {
    throw new AppError(403, 'FORBIDDEN', 'Your role cannot do this');
  }
  req.user = user;
  next();
};

async function startSession(res: Response, user: User) {
  const refresh = randomBytes(32).toString('base64url');
  await rows(`INSERT INTO refresh_tokens (token_hash, user_id, expires_at) VALUES ($1, $2, now() + $3 * interval '1 day')`, [
    hash(refresh), user.id, REFRESH_DAYS,
  ]);
  res.cookie(COOKIE, refresh, {
    httpOnly: true, sameSite: 'strict', secure: config.COOKIE_SECURE,
    path: '/api/v1/auth', maxAge: REFRESH_DAYS * 86_400_000,
  });
  res.json({ accessToken: jwt.sign({}, config.JWT_SECRET, { subject: user.id, expiresIn: '15m' }), user });
}

const loginLimit = rateLimit({
  windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false,
  skip: () => config.NODE_ENV === 'test',
  handler: () => { throw new AppError(429, 'TOO_MANY_REQUESTS', 'Too many tries. Wait one minute.'); },
});
const Login = z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) });
const FAKE_HASH = bcrypt.hashSync('nobody', 10); // same work for unknown emails, so timing reveals nothing

export const authRouter = Router()
  .post('/login', loginLimit, async (req, res) => {
    const { email, password } = Login.parse(req.body);
    const found = await one('SELECT id, password_hash FROM users WHERE email = $1 AND active', [email]);
    const ok = await bcrypt.compare(password, found?.password_hash ?? FAKE_HASH);
    if (!found || !ok) throw unauthorized('Email or password is wrong');
    await startSession(res, (await loadUser(found.id))!);
  })
  // There is no open registration. An administrator makes every account.
  .post('/refresh', async (req: Request, res) => {
    const token = hash(String(req.cookies[COOKIE] ?? ''));
    const used = await one(
      `UPDATE refresh_tokens SET revoked_at = now()
       WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now() RETURNING user_id`,
      [token],
    );
    if (!used) {
      // An old token being used again (after a short grace for two open tabs) may be stolen: end all sessions.
      await rows(
        `UPDATE refresh_tokens SET revoked_at = now() WHERE revoked_at IS NULL AND user_id =
           (SELECT user_id FROM refresh_tokens WHERE token_hash = $1 AND revoked_at < now() - interval '30 seconds')`,
        [token],
      );
      throw unauthorized();
    }
    const user = await loadUser(used.user_id);
    if (!user) throw unauthorized();
    await startSession(res, user);
  })
  .post('/logout', async (req, res) => {
    await rows('UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1', [hash(String(req.cookies[COOKIE] ?? ''))]);
    res.clearCookie(COOKIE, { path: '/api/v1/auth' }).status(204).end();
  });
