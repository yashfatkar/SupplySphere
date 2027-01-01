'use client';
import { useState } from 'react';
import { Amount, BatchLink, ById, Show, usePlaces, useGet, useSend } from '@/components/data';
import { useSession } from '@/components/shell';
import { Button, Card, Facts, Field, input, Problem, Status, Table, Title } from '@/components/ui';
import { day, download, money, num, type Row, time } from '@/lib/api';

function Receive({ p }: { p: Row }) {
  const bins = usePlaces().find((w) => w.id === p.warehouse_id)?.bins ?? [];
  const send = useSend();
  const open = p.lines.filter((l: Row) => Number(l.open) > 0);
  const [note, setNote] = useState('');
  const [bin, setBin] = useState('');
  const [got, setGot] = useState<Record<string, { qty?: string; lot?: string }>>({});
  const lines = open.filter((l: Row) => Number(got[l.id]?.qty) > 0).map((l: Row) => ({ lineId: l.id, qty: Number(got[l.id]!.qty), supplierLot: got[l.id]!.lot ?? '' }));
  return (
    <Card title="Goods have arrived">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.run(`/purchase-orders/${p.id}/receipts`, { deliveryNote: note, binId: bin || bins[0]?.id, lines }, () => { setGot({}); setNote(''); }); }}>
        <div className="grid gap-4 sm:grid-cols-2"><Field label="Number on the delivery note"><input required value={note} onChange={(e) => setNote(e.target.value)} /></Field><Field label="Put it in bin"><select value={bin || bins[0]?.id} onChange={(e) => setBin(e.target.value)}>{bins.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}</select></Field></div>
        {open.map((l: Row) => <div key={l.id} className="grid items-end gap-4 border-t border-line pt-4 sm:grid-cols-3"><p><b className="font-semibold">{l.name}</b><br /><span className="text-soft">{num(l.open)} {l.unit} still open</span></p>
          <Field label={`${l.name}: number of ${l.unit}`}><input type="number" min="0" step="any" value={got[l.id]?.qty ?? ''} onChange={(e) => setGot({ ...got, [l.id]: { ...got[l.id], qty: e.target.value } })} /></Field>
          <Field label={`${l.name}: lot number of the supplier`}><input required={Number(got[l.id]?.qty) > 0} value={got[l.id]?.lot ?? ''} onChange={(e) => setGot({ ...got, [l.id]: { ...got[l.id], lot: e.target.value } })} /></Field></div>)}
        <Problem error={send.error} />
        <Button type="submit" busy={send.busy} disabled={!lines.length}>Book the goods</Button>
      </form>
    </Card>
  );
}

function Answer({ p, sandbox }: { p: Row; sandbox?: boolean }) {
  const [on, setOn] = useState(p.promised_on ?? p.expected_on);
  const send = useSend();
  const path = sandbox ? `/sandbox/purchase-orders/${p.id}/answer` : `/purchase-orders/${p.id}/answer`;
  return (
    <Card title={sandbox ? 'Play the supplier (sandbox)' : 'Your answer'}>
      {sandbox && <p className="mb-4">No real supplier is connected. These buttons answer in their place.</p>}
      <div className="flex flex-wrap items-end gap-3"><div className="w-52"><Field label="We deliver on"><input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></Field></div>
        <Button busy={send.busy} onClick={() => send.run(path, { answer: 'confirmed', promisedOn: on })}>Confirm this date</Button>{p.status === 'sent' && <Button tone="danger" busy={send.busy} onClick={() => send.run(path, { answer: 'declined' })}>We cannot deliver</Button>}</div>
      <div className="mt-3"><Problem error={send.error} /></div>
    </Card>
  );
}

function Detail({ id }: { id: string }) {
  const user = useSession().user!;
  const q = useGet(`/purchase-orders/${id}`, { every: 4000 });
  const send = useSend();
  const [note, setNote] = useState('');
  return (
    <Show of={q}>{(p) => (
      <>
        <Title code={p.supplier} status={p.status} late={p.late} action={<>{['buyer', 'supplier', 'admin'].includes(user.role) && <Button tone="plain" onClick={() => download(`/purchase-orders/${id}/message`, `${p.code}.txt`)}>Order as text file</Button>}{user.role === 'buyer' && ['waiting', 'approved', 'sent', 'confirmed'].includes(p.status) && <Button tone="danger" busy={send.busy} onClick={() => confirm(`Cancel ${p.code}?`) && send.run(`/purchase-orders/${id}/cancel`)}>Cancel the order</Button>}</>}>{p.code}</Title>
        <Problem error={send.error} />
        {p.job?.last_error && p.status === 'approved' && <p role="status" className="rounded border border-hold bg-hold/20 px-4 py-3">The supplier system did not answer ({p.job.attempts} tries). The order is saved and is sent again by itself.</p>}
        <Card><Facts list={[['Deliver to', p.warehouse_name], ['Wanted on', day(p.expected_on)], ['Promised for', p.promised_on && day(p.promised_on)], ['Total', money(p.total)], ['Ordered by', p.created_by_name], ['Approved by', p.approved_by_name], ['Note', p.note]]} /></Card>
        {user.role === 'finance' && p.status === 'waiting' && <Card title="Your decision"><div className="space-y-3"><input aria-label="Note" placeholder="Note (optional)" className={input} value={note} onChange={(e) => setNote(e.target.value)} /><div className="flex gap-3"><Button busy={send.busy} onClick={() => send.run(`/purchase-orders/${id}/decision`, { approve: true, note: note || undefined })}>Approve {money(p.total)}</Button><Button tone="danger" busy={send.busy} onClick={() => send.run(`/purchase-orders/${id}/decision`, { approve: false, note: note || undefined })}>Refuse</Button></div></div></Card>}
        {user.role === 'supplier' && ['sent', 'confirmed', 'partly'].includes(p.status) && <Answer p={p} />}
        {user.role === 'buyer' && p.status === 'sent' && <Answer p={p} sandbox />}
        <Card title="Lines"><Table head={['Item', 'Ordered', 'In stock units', 'Arrived', 'Price', 'Amount']}>{p.lines.map((l: Row) => <tr key={l.id}><td className="font-semibold">{l.name}</td><td><Amount v={l.qty} unit={l.unit} /></td><td><Amount v={l.base_qty} unit={l.base_unit} /></td><td><Amount v={l.received} unit={l.base_unit} /></td><td>{money(l.price)}</td><td>{money(l.amount)}</td></tr>)}</Table></Card>
        {user.role === 'warehouse' && ['sent', 'confirmed', 'partly'].includes(p.status) && <Receive p={p} />}
        {p.receipts.length > 0 && <Card title="Deliveries">{p.receipts.map((r: Row) => <div key={r.id} className="border-t border-line py-3 first:border-0 first:pt-0"><p><b className="font-semibold">{r.code}</b>, delivery note {r.delivery_note}, {time(r.at)}, {r.received_by}</p><ul className="mt-2 space-y-1">{r.batches.map((b: Row) => <li key={b.id} className="flex flex-wrap items-center gap-3">{user.role === 'supplier' ? <b>{b.code}</b> : <BatchLink id={b.id} code={b.code} />}<span>{b.name}, {num(b.qty)} {b.unit}, lot {b.lot}</span><Status value={b.status} /></li>)}</ul></div>)}</Card>}
      </>
    )}</Show>
  );
}
export default function Page() { return <ById>{(id) => <Detail id={id} />}</ById>; }
