'use client';
import { useState } from 'react';
import { Amount, BarKey, BatchLink, ListOf, StockBar, To, usePlaces } from '@/components/data';
import { Button, Card, input, Status, Title } from '@/components/ui';
import { day, download, money, num } from '@/lib/api';

export default function Stock() {
  const [search, setSearch] = useState('');
  const [warehouseId, setPlace] = useState('');
  const places = usePlaces();
  const find = (label: string) => <input aria-label={label} placeholder={label} className={`${input} sm:max-w-xs`} value={search} onChange={(e) => setSearch(e.target.value)} />;
  return (
    <>
      <Title action={<Button tone="plain" onClick={() => download('/stock.csv', 'stock.csv')}>Download as CSV</Button>}>Stock</Title>
      <Card>
        <div className="mb-4 flex flex-wrap gap-3">{find('Find an item or a batch')}{places.length > 1 && <select aria-label="Warehouse" className={`${input} sm:max-w-xs`} value={warehouseId} onChange={(e) => setPlace(e.target.value)}><option value="">All warehouses</option>{places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</div>
        <BarKey />
        <ListOf path="/stock" query={{ search, warehouseId }} head={['Item', 'Warehouse', 'Stock', 'Free', 'Kept', 'On hold', 'Value']} row={(s) => (
          <tr key={s.id + s.warehouse_id}><td><To href={`/item?id=${s.id}`}>{s.name}</To><br /><span className="text-sm text-soft">{s.sku}</span></td><td>{s.warehouse}</td><td className="w-1/4 pt-4!"><StockBar {...(s as any)} /></td><td><Amount v={s.free} unit={s.unit} />{Number(s.free) < Number(s.safety_stock) && <p className="text-sm font-semibold text-stop">below {num(s.safety_stock)}</p>}</td><td>{num(s.reserved)}</td><td>{num(s.hold)}</td><td>{money(s.value)}</td></tr>)} empty="No stock found." />
      </Card>
      <Card title="Batches"><ListOf path="/batches" query={{ search }} states={['released', 'hold', 'rejected']} head={['Batch', 'Item', 'Bin', 'Quantity', 'Kept', 'Good until', 'Status']} row={(b) => <tr key={b.id + b.bin_id}><td><BatchLink id={b.id} code={b.code} /></td><td>{b.name}</td><td>{b.bin}</td><td><Amount v={b.qty} unit={b.unit} /></td><td>{num(b.reserved)}</td><td className="whitespace-nowrap">{day(b.expires_on)}</td><td><Status value={b.status} /></td></tr>} empty="No batch found." /></Card>
    </>
  );
}
