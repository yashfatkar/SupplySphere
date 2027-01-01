'use client';
import { useState } from 'react';
import { AddForm } from '@/components/add-form';
import { ListOf, To } from '@/components/data';
import { useSession } from '@/components/shell';
import { Card, input, Title } from '@/components/ui';
import { money, num } from '@/lib/api';

const KIND: Record<string, string> = { raw: 'Raw material', part: 'Part we make', finished: 'Finished goods' };
export default function Items() {
  const role = useSession().user!.role;
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  return (
    <>
      <Title>Items and recipes</Title>
      <Card>
        <div className="mb-4 flex flex-wrap gap-3"><input aria-label="Find an item" placeholder="Find an item" className={`${input} sm:max-w-xs`} value={search} onChange={(e) => setSearch(e.target.value)} /><select aria-label="Kind" className={`${input} sm:max-w-xs`} value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All kinds</option>{Object.entries(KIND).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></div>
        <ListOf path="/items" query={{ search, kind }} head={['Item', 'Kind', 'Counted in', 'Cost', 'Keep at least', 'Recipe']} row={(i) => <tr key={i.id}><td><To href={`/item?id=${i.id}`}>{i.name}</To><br /><span className="text-sm text-soft">{i.sku}</span></td><td>{KIND[i.kind]}</td><td>{i.unit}</td><td>{money(i.cost)}</td><td>{num(i.safety_stock)}</td><td>{i.kind === 'raw' ? '–' : i.bom_version ? `Version ${i.bom_version}` : 'None yet'}</td></tr>} />
      </Card>
      {['planner', 'admin'].includes(role) && <Card><AddForm title="Add an item" path="/items" inputs={[{ name: 'sku', label: 'Short code (SKU)' }, { name: 'name', label: 'Name' }, { name: 'kind', label: 'Kind', options: Object.entries(KIND) }, { name: 'unit', label: 'Counted in', options: [['pc', 'Pieces'], ['m', 'Metres'], ['kg', 'Kilograms'], ['l', 'Litres']] }, { name: 'cost', label: 'Cost for one', type: 'number' }, { name: 'safetyStock', label: 'Keep at least', type: 'number', value: 0 }, { name: 'leadDays', label: 'Days to buy or make it', type: 'number', value: 1 }, { name: 'shelfDays', label: 'Good for how many days (optional)', type: 'number', optional: true }]} /></Card>}
    </>
  );
}
