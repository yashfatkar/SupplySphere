export type Role = 'buyer' | 'supplier' | 'warehouse' | 'planner' | 'quality' | 'finance' | 'admin';
export type User = { id: string; name: string; email: string; role: Role };
export type Row = Record<string, any>;
export type List = { data: Row[]; page: number; pageSize: number; total: number };

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields: Record<string, string> = {}, public problems: { line: number; message: string }[] = []) { super(message); }
}

const BASE = '/api/v1';
// The token stays in memory only, so other scripts cannot read it from browser storage.
let token: string | null = null;
let renewing: Promise<User | null> | null = null;

async function toError(res: Response) {
  const body = await res.json().catch(() => null);
  return new ApiError(res.status, body?.error?.code ?? 'NETWORK', body?.error?.message ?? 'The server did not answer. Please try again.', body?.error?.fields, body?.error?.problems);
}

/** Uses the refresh cookie to stay signed in. Several calls at once share one renewal. */
export function renew(): Promise<User | null> {
  renewing ??= fetch(`${BASE}/auth/refresh`, { method: 'POST' })
    .then(async (res) => {
      if (!res.ok) { token = null; return null; }
      const body = await res.json();
      token = body.accessToken;
      return body.user as User;
    })
    .catch(() => null)
    .finally(() => { renewing = null; });
  return renewing;
}

export async function send(path: string, init: RequestInit = {}): Promise<Response> {
  const go = () => fetch(BASE + path, { ...init, headers: { ...(typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}), ...init.headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  let res = await go();
  if (res.status === 401 && !path.startsWith('/auth/') && (await renew())) res = await go();
  if (!res.ok) throw await toError(res);
  return res;
}

export async function api<T = Row>(path: string, method = 'GET', body?: unknown, headers?: Record<string, string>): Promise<T> {
  const res = await send(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return (res.status === 204 ? null : await res.json()) as T;
}

export async function login(email: string, password: string): Promise<User> {
  const body = await api<{ accessToken: string; user: User }>('/auth/login', 'POST', { email, password });
  token = body.accessToken;
  return body.user;
}
export async function logout() {
  await api('/auth/logout', 'POST').catch(() => {});
  token = null;
}

/** Money arrives as text and is only formatted here, never calculated. */
export const money = (amount: string | number, currency = 'INR') => new Intl.NumberFormat('en-IN', { style: 'currency', currency, minimumFractionDigits: Number(amount) % 1 ? 2 : 0 }).format(Number(amount));
export const time = (d?: string | null) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '–');
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const words = (code: string) => code.replaceAll('_', ' ');

export const day = (d?: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
/** "100.000" becomes 100, and "7.160" becomes 7.16. */
export const num = (v: string | number | null | undefined) => Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });

export async function download(path: string, name: string) {
  const url = URL.createObjectURL(await (await send(path)).blob());
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A random id (UUID). crypto.randomUUID is missing when a phone opens the app over plain http. */
export const newKey = () => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 15) | 64; b[8] = (b[8]! & 63) | 128;
  return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
};
