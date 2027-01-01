'use client';
import { type ButtonHTMLAttributes, cloneElement, type ReactElement, type ReactNode, useId } from 'react';
import { ApiError } from '@/lib/api';

export function Button({ tone = 'main', busy, className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'main' | 'plain' | 'danger'; busy?: boolean }) {
  const look = { main: 'bg-main text-white hover:bg-main-dark', plain: 'bg-panel text-main border border-main hover:bg-main/10', danger: 'bg-panel text-stop border border-stop hover:bg-stop/10' }[tone];
  return <button type="button" {...p} disabled={p.disabled || busy} aria-busy={busy} className={`min-h-11 rounded px-5 py-2 font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${look} ${className}`} />;
}

export function Card({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded border border-line bg-panel p-4 sm:p-5">
      {(title || action) && <div className="mb-4 flex flex-wrap items-center justify-between gap-3">{title && <h2 className="text-2xl">{title}</h2>}{action}</div>}
      {children}
    </section>
  );
}

export const input = 'w-full min-h-11 rounded border border-soft/50 bg-panel px-3 py-2 aria-invalid:border-stop';
export function Field({ label, error, children }: { label: string; error?: string; children: ReactElement<any> }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-medium">{label}</label>
      {cloneElement(children, { id, className: `${input} ${children.props.className ?? ''}`, 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? `${id}-e` : undefined })}
      {error && <p id={`${id}-e`} className="mt-1 text-sm text-stop">{error}</p>}
    </div>
  );
}

const good = 'bg-go text-white', wait = 'bg-hold text-ink', bad = 'bg-stop text-white', busy = 'bg-main text-white';
const LOOK: Record<string, string> = {
  released: good, passed: good, received: good, delivered: good, done: good, booked: good, active: good, sent: busy, confirmed: busy, partly: busy, in_progress: busy, packed: busy, approved: busy,
  hold: wait, waiting: wait, open: wait, planned: wait, draft: wait, pending: wait, sending: wait, rejected: bad, failed: bad, declined: bad, refused: bad, late: bad,
};
const NAME: Record<string, string> = { hold: 'On hold', waiting: 'Waits for a yes', partly: 'Partly here', in_progress: 'In progress' };
/** Square and filled, like the tags that hang on goods in a store. */
export function Status({ value }: { value: string }) {
  return <span className={`inline-block whitespace-nowrap rounded-sm px-2 py-0.5 font-head text-base leading-tight ${LOOK[value] ?? 'bg-line text-ink'}`}>{NAME[value] ?? value[0]!.toUpperCase() + value.slice(1)}</span>;
}

export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null;
  const message = error instanceof ApiError ? error.message : 'Cannot reach the server. Check your connection and try again.';
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded border border-stop bg-stop/10 px-4 py-3 text-stop">
      <p>{message}</p>{retry && <Button tone="danger" onClick={retry}>Try again</Button>}
    </div>
  );
}
export const Loading = () => <p role="status" className="py-6 text-soft">Loading…</p>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="rounded border border-dashed border-line px-4 py-8 text-center text-soft">{children}</p>;

export function Pager({ page, pageSize, total, go }: { page: number; pageSize: number; total: number; go: (page: number) => void }) {
  const last = Math.max(1, Math.ceil(total / pageSize));
  if (last === 1) return null;
  return (
    <nav aria-label="Pages" className="mt-4 flex items-center gap-3">
      <Button tone="plain" disabled={page <= 1} onClick={() => go(page - 1)}>Previous</Button>
      <span>Page {page} of {last}</span>
      <Button tone="plain" disabled={page >= last} onClick={() => go(page + 1)}>Next</Button>
    </nav>
  );
}

export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left [&_td]:border-t [&_td]:border-line [&_td]:py-2.5 [&_td]:align-top [&_td]:pr-4 [&_th]:whitespace-nowrap [&_th]:pb-2 [&_th]:pr-4 [&_th]:font-medium [&_th]:text-soft">
        <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Label and value pairs at the top of a record. */
export const Facts = ({ list }: { list: [string, ReactNode][] }) => (
  <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-4">{list.filter(([, v]) => v !== null && v !== undefined && v !== false && v !== '').map(([k, v]) => <div key={k}><dt className="text-sm text-soft">{k}</dt><dd className="font-medium">{v}</dd></div>)}</dl>
);

export function Title({ children, code, status, late, action }: { children: ReactNode; code?: string; status?: string; late?: boolean; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b-4 border-ink pb-3">
      <div className="flex flex-wrap items-center gap-3"><h1 className="text-4xl">{children}</h1>{code && <span className="font-head text-2xl text-soft">{code}</span>}{status && <Status value={status} />}{late && <Status value="late" />}</div>
      {action && <div className="flex flex-wrap gap-2">{action}</div>}
    </div>
  );
}
