'use client';
import { useState } from 'react';
import { BatchLink, ById, Show, useGet, useSend } from '@/components/data';
import { useSession } from '@/components/shell';
import { Button, Card, Empty, Facts, Field, Problem, Table, Title } from '@/components/ui';
import { num, type Row, time } from '@/lib/api';

const limit = (c: Row) => `${c.min !== null && c.max !== null ? `${num(c.min)} to ${num(c.max)}` : c.min !== null ? `at least ${num(c.min)}` : `at most ${num(c.max)}`} ${c.unit}`;
const outside = (c: Row, v?: string) => !!v && ((c.min !== null && Number(v) < Number(c.min)) || (c.max !== null && Number(v) > Number(c.max)));

function Check({ q }: { q: Row }) {
  const send = useSend();
  const [values, setValues] = useState<Record<string, string>>({});
  const [good, setGood] = useState(true);
  const [note, setNote] = useState('');
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.run(`/inspections/${q.id}/result`, { values: q.checks.map((c: Row) => ({ checkId: c.id, value: Number(values[c.id]) })), looksGood: good, note: note || undefined }); }}>
      <div className="grid gap-4 sm:grid-cols-2">{q.checks.map((c: Row) => <Field key={c.id} label={`${c.name} (${limit(c)})`} error={outside(c, values[c.id]) ? 'Outside the limits. The batch will be rejected.' : undefined}><input type="number" step="any" required value={values[c.id] ?? ''} onChange={(e) => setValues({ ...values, [c.id]: e.target.value })} /></Field>)}</div>
      <fieldset className="flex flex-wrap gap-6"><legend className="mb-1 font-medium">How do the goods look?</legend><label className="flex min-h-11 items-center gap-2"><input type="radio" className="size-5" checked={good} onChange={() => setGood(true)} />Good</label><label className="flex min-h-11 items-center gap-2"><input type="radio" className="size-5" checked={!good} onChange={() => setGood(false)} />Something is wrong</label></fieldset>
      <Field label={good ? 'Note (optional)' : 'What is wrong?'}><textarea rows={2} required={!good} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <Problem error={send.error} /><Button type="submit" busy={send.busy}>Save the result</Button>
    </form>
  );
}
function Detail({ id }: { id: string }) {
  const role = useSession().user!.role;
  const data = useGet(`/inspections/${id}`);
  return (
    <Show of={data}>{(q) => (
      <>
        <Title code={q.name} status={q.status}>{q.code}</Title>
        <Card><Facts list={[['Batch', <BatchLink key="b" id={q.batch_id} code={q.batch} />], ['Quantity', `${num(q.qty)} ${q.unit}`], ['Lot of the supplier', q.supplier_lot], ['Why', q.why], ['Checked by', q.decided_by], ['Checked at', q.decided_at && time(q.decided_at)], ['Note', q.note]]} /></Card>
        {q.status === 'open' ? <Card title="Result">{role === 'quality' ? <Check q={q} /> : <Empty>Quality has not checked this batch yet.</Empty>}</Card> : <Card title="Measured">{q.results.length ? <Table head={['Measure', 'Allowed', 'Measured', '']}>{q.results.map((r: Row) => <tr key={r.name}><td className="font-semibold">{r.name}</td><td>{limit(r)}</td><td>{num(r.value)} {r.unit}</td><td className={r.ok ? 'font-semibold text-go' : 'font-semibold text-stop'}>{r.ok ? 'Inside' : 'Outside'}</td></tr>)}</Table> : <Empty>Only a look at the goods.</Empty>}</Card>}
      </>
    )}</Show>
  );
}
export default function Page() { return <ById>{(id) => <Detail id={id} />}</ById>; }
