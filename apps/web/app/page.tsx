'use client';
import Link from 'next/link';
import { ListOf, Show, To, useGet } from '@/components/data';
import { useSession } from '@/components/shell';
import { Card, Status, Title } from '@/components/ui';
import { day } from '@/lib/api';

const TILES: Record<string, [text: string, path: string, look: 'work' | 'bad']> = {
  approvals: ['orders wait for approval', '/purchasing', 'work'], corrections: ['stock corrections wait for a yes', '/adjustments', 'work'], lateDeliveries: ['deliveries are late', '/purchasing', 'bad'], deliveries: ['deliveries are coming', '/purchasing', 'work'],
  checks: ['batches wait for a check', '/quality', 'work'], toRelease: ['work orders are planned', '/production', 'work'], toIssue: ['work orders need their material', '/production', 'work'], running: ['work orders are running', '/production', 'work'],
  toPack: ['customer orders to pack', '/dispatch', 'work'], toSend: ['packed orders to send', '/dispatch', 'work'], lateOrders: ['customer orders are late', '/dispatch', 'bad'], stops: ['lines stand still', '/production', 'bad'],
  failedJobs: ['messages to partners failed', '/problems', 'bad'], toAnswer: ['orders wait for your date', '/purchasing', 'work'], toDeliver: ['orders to deliver', '/purchasing', 'work'],
};

export default function Start() {
  const user = useSession().user!;
  const today = useGet<Record<string, number>>('/today', { every: 15_000 });
  const inside = user.role !== 'supplier';
  return (
    <>
      <Title>Good day, {user.name.split(' ')[0]}</Title>
      <Show of={today}>{(t) => (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Object.entries(t).map(([key, n]) => { const [text, path, look] = TILES[key]!; const on = n > 0; return (
            <li key={key}><Link href={path} className={`flex h-full items-center gap-4 rounded border border-l-8 bg-panel p-4 hover:border-main ${!on ? 'border-line' : look === 'bad' ? 'border-stop' : 'border-hold'}`}><b className="font-head text-5xl font-semibold">{n}</b><span>{text}</span></Link></li>); })}
        </ul>
      )}</Show>
      {inside && <div className="grid gap-5 *:min-w-0 xl:grid-cols-2">
        <Card title="Next work orders" action={<To href="/production">All work orders</To>}><ListOf path="/work-orders" query={{ pageSize: '5', status: 'active' }} head={['Order', 'Make', 'Due', 'Status']} row={(w) => <tr key={w.id}><td><To href={`/work-order?id=${w.id}`}>{w.code}</To></td><td>{Number(w.qty)} × {w.name}</td><td className="whitespace-nowrap">{day(w.due_on)}</td><td><Status value={w.late ? 'late' : w.status} /></td></tr>} /></Card>
        <Card title="Next customer orders" action={<To href="/dispatch">All customer orders</To>}><ListOf path="/orders" query={{ pageSize: '5', status: 'active' }} head={['Order', 'Customer', 'Due', 'Status']} row={(o) => <tr key={o.id}><td><To href={`/customer-order?id=${o.id}`}>{o.code}</To></td><td>{o.customer}</td><td className="whitespace-nowrap">{day(o.due_on)}</td><td><Status value={o.late ? 'late' : o.status} /></td></tr>} /></Card>
      </div>}
      {!inside && <Card title="Your orders"><ListOf path="/purchase-orders" head={['Order', 'Deliver to', 'By', 'Status']} row={(p) => <tr key={p.id}><td><To href={`/purchase?id=${p.id}`}>{p.code}</To></td><td>{p.warehouse_name}</td><td>{day(p.promised_on ?? p.expected_on)}</td><td><Status value={p.status} /></td></tr>} empty="No orders yet." /></Card>}
    </>
  );
}
