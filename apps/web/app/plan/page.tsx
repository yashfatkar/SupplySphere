'use client';
import { useState } from 'react';
import { Amount, Show, useGet, usePlaces } from '@/components/data';
import { NewOrder } from '@/components/new-purchase';
import { NewWork } from '@/components/new-work';
import { useSession } from '@/components/shell';
import { Button, Card, Empty, input, Loading, Status, Table, Title } from '@/components/ui';
import { day, num, plural, type Row } from '@/lib/api';

const TEXT: Record<string, string> = { buy: 'Buy', make: 'Make', bring_forward: 'Ask for an earlier delivery', no_supplier: 'Nobody sells this' };
const sku = (s: string) => s.replace(' to make', '');

function Advice({ a, role }: { a: Row; role: string }) {
  const [open, setOpen] = useState(false);
  const can = (a.action === 'buy' && role === 'buyer') || (a.action === 'make' && role === 'planner');
  return (
    <li className="py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-lg"><b className="font-semibold">{TEXT[a.action]}: {num(a.qty)} {a.unit} {a.name}</b> {a.late && <Status value="late" />}</p>
          <p>{a.action === 'buy' && a.offer && `${num(a.order_qty)} × ${a.offer.unit} from ${a.offer.supplier}. `}{a.action === 'bring_forward' ? `${a.source} comes too late. ` : a.late ? `Start today. It was needed earlier than it can arrive. ` : `Start on ${day(a.start_on)}. `}Needed on {day(a.needed_on)} for {sku(a.reason)}.</p></div>
        {can && <Button tone="plain" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close' : a.action === 'buy' ? 'Order this' : 'Plan this'}</Button>}
      </div>
      {open && <div className="mt-4 rounded border border-line bg-floor p-4">{a.action === 'buy' ? <NewOrder start={{ supplierId: a.offer.supplier_id, itemId: a.item_id, qty: String(Number(a.order_qty)) }} /> : <NewWork start={{ itemId: a.item_id, qty: String(Number(a.qty)), dueOn: a.needed_on }} />}</div>}
    </li>
  );
}

function Forecast({ f }: { f: Row }) {
  const top = Math.max(1, ...f.weeks.map(Number));
  return (
    <figure><figcaption className="mb-2"><b className="font-semibold">{f.name}</b>: about {num(f.per_week)} each week, usually wrong by {num(f.error)}</figcaption>
      <div role="img" aria-label={`Sold in the last ${f.weeks.length} weeks: ${f.weeks.map(num).join(', ')}`} className="flex h-28 items-end gap-1 border-b-2 border-ink">{f.weeks.map((w: string, n: number) => <span key={n} className="flex-1 bg-main text-center text-xs text-white" style={{ height: `${(100 * Number(w)) / top}%` }}>{num(w)}</span>)}</div></figure>
  );
}

function View({ place }: { place: string }) {
  const role = useSession().user!.role;
  const q = useGet(`/plan?warehouseId=${place}`);
  return (
    <Show of={q}>{(p) => (
      <>
        <Card title={`${plural(p.advice.length, 'step')} for the next weeks`}>
          <p className="max-w-3xl">The computer looks at customer orders, work orders, recipes, free stock, deliveries on the way and the number of days each thing takes. It only gives advice. A person decides.</p>
          {p.advice.length ? <ul className="mt-2 divide-y divide-line">{p.advice.map((a: Row, n: number) => <Advice key={n + a.item_id} a={a} role={role} />)}</ul> : <div className="mt-4"><Empty>Nothing to buy or make. Everything is covered.</Empty></div>}
        </Card>
        <Card title="When to order again"><p className="mb-3">Order again when free stock and deliveries together are below: use per day × days to deliver + safety stock.</p>
          <Table head={['Material', 'Free', 'On the way', 'Use per day', 'Days', 'Order below', '']}>{p.reorder.map((r: Row) => <tr key={r.sku}><td className="font-semibold">{r.name}</td><td><Amount v={r.free} unit={r.unit} /></td><td>{num(r.on_order)}</td><td>{num(r.per_day)}</td><td>{r.lead_days}</td><td>{num(r.reorder_point)}</td><td>{r.below ? <b className="text-stop">Order now</b> : 'Enough'}</td></tr>)}</Table></Card>
        <div className="grid items-start gap-5 *:min-w-0 xl:grid-cols-2">
          <Card title="Sold in the last weeks"><div className="space-y-6">{p.forecast.map((f: Row) => <Forecast key={f.sku} f={f} />)}</div></Card>
          <Card title="Work for the lines">{p.lines.map((l: Row) => <div key={l.id} className="mb-5"><p className="mb-2"><b className="font-semibold">{l.name}</b>, {num(l.hours_per_week)} hours each week</p><ul className="space-y-1">{l.weeks.map((w: Row) => <li key={w.week} className="grid grid-cols-[6rem_1fr_3.5rem] items-center gap-3"><span>{day(w.week).replace(/ \d{4}$/, '')}</span><span className="h-4 overflow-hidden rounded-sm bg-line"><span className={`block h-full ${w.percent > 100 ? 'bg-stop' : 'bg-main'}`} style={{ width: `${Math.min(100, w.percent)}%` }} /></span><span className={w.percent > 100 ? 'font-semibold text-stop' : ''}>{w.percent} %</span></li>)}</ul></div>)}</Card>
        </div>
      </>
    )}</Show>
  );
}

export default function Plan() {
  const places = usePlaces();
  const [chosen, setPlace] = useState('');
  const place = chosen || places[0]?.id;
  return (
    <>
      <Title action={places.length > 1 && <select aria-label="Warehouse" className={input} value={place} onChange={(e) => setPlace(e.target.value)}>{places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}>What to buy and make</Title>
      {place ? <View key={place} place={place} /> : <Loading />}
    </>
  );
}
