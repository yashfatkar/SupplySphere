'use client';
import { useState } from 'react';
import { AddForm } from '@/components/add-form';
import { ById, Show, To, useGet, useItems, useSend } from '@/components/data';
import { useSession } from '@/components/shell';
import { Button, Card, Empty, Facts, Field, Problem, Status, Table, Title } from '@/components/ui';
import { day, money, num, type Row } from '@/lib/api';

/** A recipe (bill of materials) is never changed. Saving makes a new version as a draft. */
function NewRecipe({ item, from }: { item: Row; from?: Row }) {
  const materials = [...useItems('raw'), ...useItems('part')].filter((i) => i.id !== item.id);
  const send = useSend();
  const [minutes, setMinutes] = useState(String(Number(from?.minutes ?? 5)));
  const [lines, setLines] = useState<{ itemId: string; qty: string; scrap: string }[]>(from?.lines.map((l: Row) => ({ itemId: l.item_id, qty: String(Number(l.qty)), scrap: String(Number(l.scrap_percent)) })) ?? [{ itemId: '', qty: '1', scrap: '0' }]);
  const set = (n: number, change: object) => setLines(lines.map((l, i) => (i === n ? { ...l, ...change } : l)));
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.run(`/items/${item.id}/boms`, { minutes: Number(minutes), lines: lines.map((l) => ({ itemId: l.itemId, qty: Number(l.qty), scrapPercent: Number(l.scrap) })) }); }}>
      <div className="sm:w-60"><Field label="Minutes of work for one"><input type="number" step="any" min="0" value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field></div>
      {lines.map((l, n) => { const unit = materials.find((m) => m.id === l.itemId)?.unit; return (
        <div key={n} className="grid items-end gap-3 border-t border-line pt-4 sm:grid-cols-[2fr_1fr_1fr_auto]">
          <Field label={`Material ${n + 1}`}><select required value={l.itemId} onChange={(e) => set(n, { itemId: e.target.value })}><option value="">Choose</option>{materials.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.unit})</option>)}</select></Field>
          <Field label={`${unit ?? 'Quantity'} for one`}><input type="number" step="any" min="0" required value={l.qty} onChange={(e) => set(n, { qty: e.target.value })} /></Field>
          <Field label="Lost, in %"><input type="number" step="any" min="0" max="50" required value={l.scrap} onChange={(e) => set(n, { scrap: e.target.value })} /></Field>
          <Button tone="plain" aria-label={`Remove material ${n + 1}`} disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, i) => i !== n))}>Remove</Button>
        </div>); })}
      <Problem error={send.error} />
      <div className="flex flex-wrap gap-3"><Button tone="plain" onClick={() => setLines([...lines, { itemId: '', qty: '1', scrap: '0' }])}>Add a material</Button><Button type="submit" busy={send.busy}>Save as a new version</Button></div>
    </form>
  );
}

const Limit = ({ c }: { c: Row }) => <>{c.min !== null && c.max !== null ? `${num(c.min)} to ${num(c.max)}` : c.min !== null ? `at least ${num(c.min)}` : `at most ${num(c.max)}`} {c.unit}</>;

function Detail({ id }: { id: string }) {
  const role = useSession().user!.role;
  const q = useGet(`/items/${id}`);
  const send = useSend();
  const [edit, setEdit] = useState(false);
  return (
    <Show of={q}>{(i) => (
      <>
        <Title code={i.sku}>{i.name}</Title>
        <Card><Facts list={[['Counted in', i.unit], ['Cost', money(i.cost)], ['Keep at least', num(i.safety_stock)], ['Days to buy or make', i.lead_days], ['Good for', i.shelf_days && `${i.shelf_days} days`]]} /></Card>
        {i.kind !== 'raw' && <Card title="Recipe (bill of materials)" action={role === 'planner' && <Button tone="plain" aria-expanded={edit} onClick={() => setEdit(!edit)}>{edit ? 'Close' : 'New version'}</Button>}>
          {edit && <div className="mb-6 rounded border border-line bg-floor p-4"><NewRecipe item={i} from={i.boms[0]} /></div>}
          <Problem error={send.error} />
          {!i.boms.length && <Empty>No recipe yet.</Empty>}
          {i.boms.map((b: Row) => <div key={b.id} className="border-t border-line py-4 first:border-0 first:pt-0"><p className="mb-2 flex flex-wrap items-center gap-3"><b className="font-head text-xl font-semibold">Version {b.version}</b><Status value={b.status} /><span className="text-soft">{num(b.minutes)} minutes for one, {b.created_by}, {day(b.created_at)}</span>{role === 'planner' && b.status !== 'active' && <Button tone="plain" busy={send.busy} onClick={() => send.run(`/boms/${b.id}/activate`)}>Use this version</Button>}</p>
            <Table head={['Material', 'For one', 'Lost']}>{b.lines.map((l: Row) => <tr key={l.item_id}><td><To href={`/item?id=${l.item_id}`}>{l.name}</To></td><td>{num(l.qty)} {l.unit}</td><td>{num(l.scrap_percent)} %</td></tr>)}</Table></div>)}
        </Card>}
        <div className="grid items-start gap-5 *:min-w-0 xl:grid-cols-2">
          <Card title="What quality measures">{i.checks.length ? <Table head={['Measure', 'Allowed']}>{i.checks.map((c: Row) => <tr key={c.id}><td className="font-semibold">{c.name}</td><td><Limit c={c} /></td></tr>)}</Table> : <Empty>Only a look at the goods.</Empty>}{['quality', 'admin'].includes(role) && <div className="mt-4"><AddForm title="Add or change a measure" path={`/items/${id}/checks`} inputs={[{ name: 'name', label: 'Name' }, { name: 'unit', label: 'Unit' }, { name: 'min', label: 'Lowest (optional)', type: 'number', optional: true }, { name: 'max', label: 'Highest (optional)', type: 'number', optional: true }]} /></div>}</Card>
          {i.kind === 'raw' ? <Card title="Who sells it"><Table head={['Supplier', 'Price', 'Days']}>{i.suppliers.map((s: Row) => <tr key={s.id}><td className="font-semibold">{s.name}</td><td>{money(s.price)} for 1 {s.unit}</td><td>{s.lead_days}</td></tr>)}</Table>
            <p className="mt-4">{i.units.length ? i.units.map((u: Row) => `1 ${u.unit} = ${num(u.factor)} ${i.unit}`).join(', ') : 'No other units.'}</p>{['planner', 'buyer', 'admin'].includes(role) && <div className="mt-4"><AddForm title="Add a unit" path={`/items/${id}/units`} inputs={[{ name: 'unit', label: 'Name (for example box)' }, { name: 'factor', label: `How many ${i.unit} are in one`, type: 'number' }]} /></div>}</Card> : null}
          {i.usedIn.length > 0 && <Card title="Used in"><Table head={['Item', 'For one']}>{i.usedIn.map((u: Row) => <tr key={u.id}><td><To href={`/item?id=${u.id}`}>{u.name}</To></td><td>{num(u.qty)} {i.unit}</td></tr>)}</Table></Card>}
        </div>
      </>
    )}</Show>
  );
}
export default function Page() { return <ById>{(id) => <Detail id={id} />}</ById>; }
