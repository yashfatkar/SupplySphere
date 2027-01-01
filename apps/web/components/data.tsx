'use client';
import { type UseQueryResult, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type ReactNode, Suspense, useState } from 'react';
import { api, type List, num, type Row, words } from '@/lib/api';
import { Card, Empty, Loading, Pager, Problem, Table } from './ui';

export const useGet = <T = Row>(path: string, options: { every?: number; off?: boolean } = {}) =>
  useQuery({ queryKey: [path], queryFn: () => api<T>(path), refetchInterval: options.every, enabled: !options.off, placeholderData: (old: T | undefined) => old as any });

/** One button press that changes something. Afterwards every list on the page is fresh again. */
export function useSend() {
  const client = useQueryClient();
  const m = useMutation({ mutationFn: ({ path, body, method }: { path: string; body?: unknown; method?: string }) => api(path, method ?? 'POST', body), onSettled: () => client.invalidateQueries() });
  return { busy: m.isPending, error: m.error, run: (path: string, body?: unknown, done?: (r: Row) => void, method?: string) => m.mutate({ path, body, method }, { onSuccess: done }) };
}

/** Shows loading, a problem, or the content. */
export function Show<T>({ of: q, children }: { of: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  if (q.data !== undefined) return <>{children(q.data as T)}</>;
  return q.error ? <Problem error={q.error} retry={q.refetch} /> : <Loading />;
}

/** A list with buttons for the status and pages. */
export function ListOf({ path, query = {}, states, head, row, empty = 'Nothing here.', every }: { path: string; query?: Record<string, string>; states?: string[]; head: string[]; row: (r: Row) => ReactNode; empty?: string; every?: number }) {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const text = new URLSearchParams(Object.entries({ ...query, status: status || query.status || '' }).filter(([, v]) => v));
  const [seen, setSeen] = useState(text.toString());
  if (seen !== text.toString()) { setSeen(text.toString()); setPage(1); }
  text.set('page', String(page));
  const q = useGet<List>(`${path}?${text}`, { every });
  return (
    <>
      {states && <div role="group" aria-label="Filter" className="mb-4 flex flex-wrap gap-2">{['', ...states].map((s) => <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)} className="min-h-10 rounded border border-line px-3 py-1 hover:border-main aria-pressed:border-ink aria-pressed:bg-ink aria-pressed:text-white">{s ? words(s)[0]!.toUpperCase() + words(s).slice(1) : 'All'}</button>)}</div>}
      <Show of={q}>{(d) => (d.data.length ? <><Table head={head}>{d.data.map(row)}</Table><Pager {...d} go={setPage} /></> : <Empty>{empty}</Empty>)}</Show>
    </>
  );
}

/** Reads ?id= from the address. */
export function ById({ children }: { children: (id: string) => ReactNode }) {
  return <Suspense fallback={<Loading />}><Inner>{children}</Inner></Suspense>;
}
function Inner({ children }: { children: (id: string) => ReactNode }) {
  const id = useSearchParams().get('id');
  return id ? <div key={id} className="space-y-5">{children(id)}</div> : <Card><Empty>This page needs a record. Open one from a list.</Empty></Card>;
}

export const To = ({ href, children }: { href: string; children: ReactNode }) => <Link href={href} className="whitespace-nowrap font-semibold text-main underline underline-offset-4">{children}</Link>;
export const BatchLink = ({ id, code }: { id: string; code: string }) => <To href={`/batch?id=${id}`}>{code}</To>;
export const Amount = ({ v, unit }: { v: string | number; unit?: string }) => <span className="whitespace-nowrap">{num(v)} <span className="text-soft">{unit}</span></span>;

/** One bar for the whole stock of an item: what is free, kept for orders, waiting for quality, and refused. */
export function StockBar({ free, reserved, hold, rejected, unit }: { free: string; reserved: string; hold: string; rejected: string; unit: string }) {
  const parts = ([['free', free, 'bg-go'], ['kept for orders', reserved, 'bg-main'], ['on hold', hold, 'bg-hold'], ['rejected', rejected, 'bg-stop']] as const).filter(([, v]) => Number(v) > 0);
  const total = parts.reduce((t, [, v]) => t + Number(v), 0);
  const label = parts.map(([n, v]) => `${num(v)} ${unit} ${n}`).join(', ') || 'Nothing in stock';
  return <div role="img" aria-label={label} title={label} className="flex h-4 w-full min-w-40 overflow-hidden rounded-sm bg-line">{parts.map(([n, v, c]) => <span key={n} className={c} style={{ width: `${(100 * Number(v)) / total}%` }} />)}</div>;
}
export const BarKey = () => <p className="mb-4 flex flex-wrap gap-x-5 gap-y-1">{[['bg-go', 'Free'], ['bg-main', 'Kept for orders'], ['bg-hold', 'On hold'], ['bg-stop', 'Rejected']].map(([c, n]) => <span key={n}><span className={`mr-2 inline-block size-3 rounded-sm ${c}`} />{n}</span>)}</p>;

export type Place = { id: string; code: string; name: string; bins: { id: string; code: string }[]; lines: { id: string; name: string }[] | null };
export const usePlaces = (off?: boolean) => useGet<{ data: Place[] }>('/warehouses', { off }).data?.data ?? [];
export const useItems = (kind?: string, off?: boolean) => useGet<List>(`/items?pageSize=100${kind ? `&kind=${kind}` : ''}`, { off }).data?.data ?? [];
