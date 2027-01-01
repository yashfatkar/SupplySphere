'use client';
import { useState } from 'react';
import { Amount, BatchLink, ById, Show, To, useGet, usePlaces, useSend } from '@/components/data';
import { useSession } from '@/components/shell';
import { Button, Card, Facts, Field, Problem, Status, Table, Title } from '@/components/ui';
import { day, newKey, num, type Row, time } from '@/lib/api';

/** How far one material is: dark = issued, blue = kept for this order, rest = missing. */
function Cover({ m }: { m: Row }) {
  const pct = (v: string) => `${Math.min(100, (100 * Number(v)) / Number(m.needed))}%`;
  return <div role="img" aria-label={`${num(m.issued)} issued, ${num(m.reserved)} kept, ${num(m.missing)} missing`} className="flex h-4 min-w-32 overflow-hidden rounded-sm bg-line"><span className="bg-ink" style={{ width: pct(m.issued) }} /><span className="bg-main" style={{ width: pct(m.reserved) }} /></div>;
}

function Output({ w, bins }: { w: Row; bins: { id: string; code: string }[] }) {
  const send = useSend();
  const [f, setF] = useState({ good: '', scrap: '0', bin: '' });
  const [key, setKey] = useState(() => newKey()); // the same key until it worked, so a second click books nothing
  const bin = f.bin || (bins.find((b) => b.code.includes('-F')) ?? bins[0])?.id;
  return (
    <form className="grid items-end gap-4 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); send.run(`/work-orders/${w.id}/outputs`, { requestKey: key, good: Number(f.good), scrap: Number(f.scrap), binId: bin }, () => { setKey(newKey()); setF({ ...f, good: '', scrap: '0' }); }); }}>
      <Field label="Good pieces"><input type="number" min="0" step="any" required value={f.good} onChange={(e) => setF({ ...f, good: e.target.value })} /></Field>
      <Field label="Scrap"><input type="number" min="0" step="any" required value={f.scrap} onChange={(e) => setF({ ...f, scrap: e.target.value })} /></Field>
      <Field label="Into bin"><select value={bin} onChange={(e) => setF({ ...f, bin: e.target.value })}>{bins.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}</select></Field>
      <Button type="submit" busy={send.busy}>Book</Button>
      <div className="sm:col-span-4"><Problem error={send.error} /></div>
    </form>
  );
}
function GiveBack({ w, bins }: { w: Row; bins: { id: string; code: string }[] }) {
  const send = useSend();
  const [f, setF] = useState({ batch: '', qty: '', bin: '' });
  return (
    <details className="mt-5 border-t border-line pt-4"><summary className="cursor-pointer font-semibold text-main">Bring unused material back</summary>
      <form className="mt-4 grid items-end gap-4 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); send.run(`/work-orders/${w.id}/return`, { batchCode: f.batch || w.used[0]?.batch, qty: Number(f.qty), binId: f.bin || bins[0]?.id }, () => setF({ ...f, qty: '' })); }}>
        <Field label="Batch"><select value={f.batch || w.used[0]?.batch} onChange={(e) => setF({ ...f, batch: e.target.value })}>{w.used.map((u: Row) => <option key={u.batch} value={u.batch}>{u.batch} {u.name}</option>)}</select></Field>
        <Field label="How many"><input type="number" min="0" step="any" required value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></Field>
        <Field label="To bin"><select value={f.bin || bins[0]?.id} onChange={(e) => setF({ ...f, bin: e.target.value })}>{bins.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}</select></Field>
        <Button type="submit" tone="plain" busy={send.busy}>Bring back</Button><div className="sm:col-span-4"><Problem error={send.error} /></div>
      </form></details>
  );
}

const NEXT: Record<string, string> = { planned: 'The planner releases it. Then all materials are kept for this order.', released: 'The warehouse brings the material to the line.', in_progress: 'The line books finished pieces. Each booking becomes a batch on hold until quality has checked it.' };

function Detail({ id }: { id: string }) {
  const role = useSession().user!.role;
  const q = useGet(`/work-orders/${id}`, { every: 5000 });
  const send = useSend();
  const places = usePlaces();
  const act = (step: string) => () => send.run(`/work-orders/${id}/${step}`, step === 'issue' ? {} : undefined);
  return (
    <Show of={q}>{(w) => {
      const bins = places.find((p) => p.id === w.warehouse_id)?.bins ?? [];
      const running = ['released', 'in_progress'].includes(w.status), missing = w.materials.some((m: Row) => Number(m.missing) > 0);
      return (
        <>
          <Title code={`${num(w.qty)} × ${w.name}`} status={w.status} late={w.late} action={role === 'planner' && <>
            {w.status === 'planned' && <Button busy={send.busy} onClick={act('release')}>Release and keep materials</Button>}{running && missing && <Button busy={send.busy} onClick={act('reserve')}>Look for material again</Button>}{w.status === 'in_progress' && <Button tone="plain" busy={send.busy} onClick={act('finish')}>End it now</Button>}
            {['planned', 'released'].includes(w.status) && <Button tone="danger" busy={send.busy} onClick={() => confirm(`Cancel ${w.code}?`) && act('cancel')()}>Cancel</Button>}</>}>{w.code}</Title>
          <Problem error={send.error} />
          {NEXT[w.status] && <p className="text-lg">{NEXT[w.status]}</p>}
          <Card><Facts list={[['Line', w.line], ['Warehouse', w.warehouse], ['Ready on', day(w.due_on)], ['Recipe', <To key="b" href={`/item?id=${w.item_id}`}>Version {w.bom_version}</To>], ['Good', `${num(w.good)} ${w.unit}`], ['Scrap', `${num(w.scrap)} ${w.unit}`]]} /></Card>
          <Card title="Materials" action={role === 'warehouse' && running && w.kept.length > 0 && <Button busy={send.busy} onClick={act('issue')}>Bring everything to the line</Button>}>
            <Table head={['Material', 'Needed', '', 'Issued', 'Kept', 'Missing', 'Free in stock']}>{w.materials.map((m: Row) => { const short = w.status === 'planned' && Number(m.free) < Number(m.needed); return <tr key={m.item_id}><td className="font-semibold">{m.name}</td><td><Amount v={m.needed} unit={m.unit} /></td><td className="pt-3.5!"><Cover m={m} /></td><td>{num(m.issued)}</td><td>{num(m.reserved)}</td><td className={running && Number(m.missing) > 0 ? 'font-semibold text-stop' : ''}>{num(m.missing)}</td><td className={short ? 'font-semibold text-stop' : ''}>{num(m.free)}{short && ' – not enough'}</td></tr>; })}</Table>
            {w.kept.length > 0 && <><h3 className="mt-5 text-xl">Take these batches</h3><Table head={['Bin', 'Batch', 'Quantity', '']}>{w.kept.map((k: Row) => { const m = w.materials.find((x: Row) => x.item_id === k.item_id); return <tr key={k.id}><td className="font-semibold">{k.bin}</td><td><BatchLink id={k.batch_id} code={k.batch} /> {m?.name}</td><td><Amount v={k.qty} unit={m?.unit} /></td><td>{role === 'warehouse' && <Button tone="plain" busy={send.busy} onClick={() => send.run(`/work-orders/${id}/issue`, { batchCode: k.batch })}>Issue</Button>}</td></tr>; })}</Table></>}
            {role === 'warehouse' && w.status === 'in_progress' && w.used.length > 0 && <GiveBack w={w} bins={bins} />}
          </Card>
          {w.status === 'in_progress' && ['planner', 'warehouse'].includes(role) && <Card title="Finished pieces"><Output w={w} bins={bins} /></Card>}
          {(w.outputs.length > 0 || w.used.length > 0) && <div className="grid items-start gap-5 *:min-w-0 xl:grid-cols-2">
            <Card title="Made so far"><Table head={['Time', 'Good', 'Scrap', 'Batch']}>{w.outputs.map((o: Row) => <tr key={o.id}><td>{time(o.at)}<br /><span className="text-sm text-soft">{o.actor}</span></td><td>{num(o.good)}</td><td>{num(o.scrap)}</td><td>{o.batch && <><BatchLink id={o.batch_id} code={o.batch} /> <Status value={o.status} /></>}</td></tr>)}</Table></Card>
            <Card title="Used batches"><Table head={['Batch', 'Material', 'Quantity']}>{w.used.map((u: Row) => <tr key={u.batch_id}><td><BatchLink id={u.batch_id} code={u.batch} /></td><td>{u.name}</td><td><Amount v={u.qty} unit={u.unit} /></td></tr>)}</Table></Card></div>}
        </>
      );
    }}</Show>
  );
}
export default function Page() { return <ById>{(id) => <Detail id={id} />}</ById>; }
