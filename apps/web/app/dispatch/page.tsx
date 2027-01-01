'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ListOf, To, useItems, usePlaces, useSend } from '@/components/data';
import { useSession } from '@/components/shell';
import { Button, Card, Field, input, Problem, Status, Title } from '@/components/ui';
import { ApiError, day, plural, send as post } from '@/lib/api';

function NewOrder() {
  const router = useRouter();
  const items = useItems('finished');
  const places = usePlaces();
  const send = useSend();
  const [f, setF] = useState({ customer: '', reference: '', address: '', warehouseId: '', dueOn: '' });
  const [qty, setQty] = useState<Record<string, string>>({});
  const bind = (k: keyof typeof f) => ({ value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  const lines = Object.entries(qty).filter(([, q]) => Number(q) > 0).map(([itemId, q]) => ({ itemId, qty: Number(q) }));
  return (
    <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); send.run('/orders', { ...f, warehouseId: f.warehouseId || places[0]?.id, lines }, (o) => router.push(`/customer-order?id=${o.id}`)); }}>
      <Field label="Customer"><input required {...bind('customer')} /></Field><Field label="Order number of the customer"><input required {...bind('reference')} /></Field><Field label="Address"><input required {...bind('address')} /></Field><Field label="Send by"><input type="date" required {...bind('dueOn')} /></Field>
      <Field label="From"><select {...bind('warehouseId')}>{places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      {items.map((i) => <Field key={i.id} label={`${i.name}: how many`}><input type="number" min="0" value={qty[i.id] ?? ''} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} /></Field>)}
      <div className="space-y-3 sm:col-span-2"><Problem error={send.error} /><Button type="submit" busy={send.busy} disabled={!lines.length}>Save the order</Button></div>
    </form>
  );
}

function Import() {
  const places = usePlaces();
  const client = useQueryClient();
  const [file, setFile] = useState<File>();
  const [state, setState] = useState<{ busy?: boolean; error?: unknown; done?: string }>({});
  const go = async () => {
    setState({ busy: true });
    try {
      const r = await (await post(`/orders/import?warehouseId=${places[0]!.id}`, { method: 'POST', body: new Blob([await file!.text()], { type: 'text/csv' }) })).json();
      setState({ done: `${plural(r.made.length, 'new order')}. ${r.known ? `${r.known} were already here and were not added again.` : ''}` });
      client.invalidateQueries();
    } catch (error) { setState({ error }); }
  };
  const bad = state.error instanceof ApiError ? state.error.problems : [];
  const sample = `data:text/csv,${encodeURIComponent(`customer,reference,address,sku,qty,due_on\r\n"Sun Hotels",SH-1,"5 Sample Road, Pune",LAMP-DESK,12,${new Date(Date.now() + 12 * 864e5).toISOString().slice(0, 10)}\r\n"Sun Hotels",SH-1,"5 Sample Road, Pune",LAMP-FLOOR,4,${new Date(Date.now() + 12 * 864e5).toISOString().slice(0, 10)}\r\n`)}`;
  return (
    <div className="space-y-4">
      <p>One line for each item. Lines with the same customer and reference become one order. If one line is wrong, nothing is saved. <a className="text-main underline underline-offset-4" href={sample} download="orders-sample.csv">Get a sample file</a></p>
      <div className="flex flex-wrap items-center gap-3"><input aria-label="CSV file" type="file" accept=".csv,text/csv" className={`${input} sm:max-w-sm`} onChange={(e) => { setFile(e.target.files?.[0]); setState({}); }} /><Button busy={state.busy} disabled={!file || !places.length} onClick={go}>Import</Button></div>
      <Problem error={state.error} />{bad.length > 0 && <ul className="list-disc space-y-1 pl-6">{bad.map((p) => <li key={p.line}><b>Line {p.line}</b> {p.message}</li>)}</ul>}{state.done && <p role="status" className="font-semibold text-go">{state.done}</p>}
    </div>
  );
}

export default function Dispatch() {
  const planner = useSession().user!.role === 'planner';
  const [open, setOpen] = useState('');
  const button = (k: string, name: string) => <Button tone={k === 'new' ? 'main' : 'plain'} aria-expanded={open === k} onClick={() => setOpen(open === k ? '' : k)}>{name}</Button>;
  return (
    <>
      <Title action={planner && <>{button('file', 'Import a file')}{button('new', 'New order')}</>}>Customer orders</Title>
      {open === 'new' && <Card title="New customer order"><NewOrder /></Card>}{open === 'file' && <Card title="Import orders from a CSV file"><Import /></Card>}
      <Card><ListOf path="/orders" every={10_000} states={['open', 'packed', 'sent', 'delivered']} head={['Order', 'Customer', 'Goods', 'Send by', 'Status']} row={(o) => <tr key={o.id}><td><To href={`/customer-order?id=${o.id}`}>{o.code}</To></td><td>{o.customer}<br /><span className="text-sm text-soft">{o.reference}</span></td><td>{o.summary}</td><td className="whitespace-nowrap">{day(o.due_on)}</td><td><Status value={o.status} /> {o.late && <Status value="late" />}</td></tr>} /></Card>
    </>
  );
}
