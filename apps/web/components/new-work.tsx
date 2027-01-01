'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useItems, usePlaces, useSend } from './data';
import { Button, Field, Problem } from './ui';
import { ApiError } from '@/lib/api';

export function NewWork({ start }: { start?: { itemId: string; qty: string; dueOn: string } }) {
  const router = useRouter();
  const items = [...useItems('finished'), ...useItems('part')].filter((i) => i.bom_version);
  const places = usePlaces().filter((p) => p.lines?.length);
  const send = useSend();
  const [f, setF] = useState({ itemId: start?.itemId ?? '', warehouseId: '', lineId: '', qty: start?.qty ?? '', dueOn: start?.dueOn ?? '' });
  const place = places.find((p) => p.id === f.warehouseId) ?? places[0];
  const bind = (k: keyof typeof f) => ({ value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  const fields = send.error instanceof ApiError ? send.error.fields : {};
  return (
    <form className="grid items-start gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); send.run('/work-orders', { itemId: f.itemId, warehouseId: place?.id, lineId: f.lineId || place?.lines?.[0]?.id, qty: Number(f.qty), dueOn: f.dueOn }, (w) => router.push(`/work-order?id=${w.id}`)); }}>
      <Field label="Make"><select required {...bind('itemId')}><option value="">Choose an item</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></Field>
      <Field label="How many" error={fields.qty}><input type="number" step="any" min="0" required {...bind('qty')} /></Field>
      <Field label="Warehouse"><select value={place?.id ?? ''} onChange={(e) => setF({ ...f, warehouseId: e.target.value, lineId: '' })}>{places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <Field label="Line"><select value={f.lineId || place?.lines?.[0]?.id || ''} onChange={(e) => setF({ ...f, lineId: e.target.value })}>{place?.lines?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
      <Field label="Ready on" error={fields.dueOn}><input type="date" required {...bind('dueOn')} /></Field>
      <div className="space-y-3 sm:col-span-2"><Problem error={send.error} /><Button type="submit" busy={send.busy}>Plan it</Button></div>
    </form>
  );
}
