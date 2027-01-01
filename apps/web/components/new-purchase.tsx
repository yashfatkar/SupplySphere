'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { type List, money, num } from '@/lib/api';
import { useGet, usePlaces, useSend } from './data';
import { Button, Field, Problem } from './ui';

/** The browser only shows a sum. The server takes prices and units from the agreement with the supplier. */
export function NewOrder({ start }: { start?: { supplierId: string; itemId: string; qty: string } }) {
  const router = useRouter();
  const suppliers = useGet<List>('/suppliers').data?.data ?? [];
  const places = usePlaces();
  const send = useSend();
  const [supplierId, setSupplier] = useState(start?.supplierId ?? '');
  const [place, setPlace] = useState('');
  const [qty, setQty] = useState<Record<string, string>>(start ? { [start.itemId]: start.qty } : {});
  const s = suppliers.find((x) => x.id === supplierId);
  const lines = Object.entries(qty).filter(([id, q]) => Number(q) > 0 && s?.items.some((i: any) => i.item_id === id)).map(([itemId, q]) => ({ itemId, qty: Number(q) }));
  const total = lines.reduce((t, l) => t + l.qty * Number(s!.items.find((i: any) => i.item_id === l.itemId).price), 0);
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.run('/purchase-orders', { supplierId, warehouseId: place || places[0]?.id, lines }, (p) => router.push(`/purchase?id=${p.id}`)); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Supplier"><select required value={supplierId} onChange={(e) => { setSupplier(e.target.value); setQty({}); }}><option value="">Choose a supplier</option>{suppliers.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.lead_days} days)</option>)}</select></Field>
        <Field label="Deliver to"><select value={place || places[0]?.id} onChange={(e) => setPlace(e.target.value)}>{places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      </div>
      {s && <ul className="divide-y divide-line border-y border-line">{s.items.map((i: any) => (
        <li key={i.item_id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <span><b className="font-semibold">{i.name}</b><br /><span className="text-soft">{money(i.price)} for 1 {i.unit}{Number(i.factor) !== 1 && ` = ${num(i.factor)} ${i.base_unit}`}{Number(i.min_qty) > 1 && `, at least ${num(i.min_qty)}`}</span></span>
          <span className="flex items-center gap-2"><input aria-label={`${i.name}, number of ${i.unit}`} type="number" min="0" step="any" className="min-h-11 w-28 rounded border border-soft/50 px-3" value={qty[i.item_id] ?? ''} onChange={(e) => setQty({ ...qty, [i.item_id]: e.target.value })} /> {i.unit}</span>
        </li>))}</ul>}
      <Problem error={send.error} />
      <div className="flex flex-wrap items-center justify-between gap-3"><span className="text-xl font-semibold">{money(total)}</span><Button type="submit" busy={send.busy} disabled={!lines.length}>Order</Button></div>
    </form>
  );
}
