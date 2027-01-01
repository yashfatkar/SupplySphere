'use client';
import { useState } from 'react';
import { Show, useGet } from '@/components/data';
import { Card, Empty, input, Table, Title } from '@/components/ui';
import { money, num, type Row } from '@/lib/api';

const Share = ({ v, good = 95, show = '' }: { v: number; good?: number; show?: string }) => <span className="flex items-center gap-3"><span className="h-3 w-28 overflow-hidden rounded-sm bg-line"><span className={`block h-full ${v >= good ? 'bg-go' : v >= good - 25 ? 'bg-hold' : 'bg-stop'}`} style={{ width: `${v}%` }} /></span>{show || num(v)} %</span>;

export default function Reports() {
  const [days, setDays] = useState('90');
  const q = useGet(`/reports?days=${days}`);
  return (
    <>
      <Title action={<select aria-label="Time" className={input} value={days} onChange={(e) => setDays(e.target.value)}><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last year</option></select>}>Reports</Title>
      <Show of={q}>{(r) => (
        <>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{([[money(Math.round(Number(r.now.stock_value))), 'value of the stock'], [`${r.orders.percent ?? 0} %`, `of ${r.orders.sent} customer orders left on time`], [r.now.on_hold, 'batches on hold'], [r.now.late_orders, 'customer orders are late now']] as const).map(([n, t]) => <li key={t} className="rounded border border-line bg-panel p-4"><b className="block font-head text-4xl font-semibold">{n}</b>{t}</li>)}</ul>
          <Card title="Suppliers">{r.suppliers.length ? <Table head={['Supplier', 'Orders', 'On time', 'Late by', 'Refused by quality']}>{r.suppliers.map((s: Row) => <tr key={s.name}><td className="font-semibold">{s.name}</td><td>{s.orders}</td><td><Share v={s.on_time} /></td><td>{Number(s.days_late) ? `${num(s.days_late)} days` : '–'}</td><td>{s.refused} %</td></tr>)}</Table> : <Empty>No deliveries in this time.</Empty>}</Card>
          <div className="grid items-start gap-5 *:min-w-0 xl:grid-cols-2">
            <Card title="Good pieces"><Table head={['Item', 'Good', 'Scrap', 'Good in %']}>{r.production.map((p: Row) => <tr key={p.sku}><td className="font-semibold">{p.name}</td><td>{num(p.good)}</td><td>{num(p.scrap)}</td><td>{num(p.yield)} %</td></tr>)}</Table></Card>
            <Card title="How old is the stock"><Table head={['Age', 'Batches', 'Value']}>{r.aging.map((a: Row) => <tr key={a.age}><td className="font-semibold">{a.age}</td><td>{a.batches}</td><td>{money(a.value)}</td></tr>)}</Table></Card>
            <Card title="Why lines stood still">{r.stops.length ? <Table head={['Line', 'Why', 'Times', 'Hours']}>{r.stops.map((s: Row) => <tr key={s.line + s.reason}><td className="font-semibold">{s.line}</td><td>{s.reason}</td><td>{s.stops}</td><td>{num(s.hours)}</td></tr>)}</Table> : <Empty>No stops in this time.</Empty>}</Card>
          </div>
        </>
      )}</Show>
    </>
  );
}
