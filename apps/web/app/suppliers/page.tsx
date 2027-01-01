'use client';
import { AddForm } from '@/components/add-form';
import { Show, useGet, useItems } from '@/components/data';
import { useSession } from '@/components/shell';
import { Card, Table, Title } from '@/components/ui';
import { type List, money, num, type Row } from '@/lib/api';

export default function Suppliers() {
  const buyer = useSession().user!.role === 'buyer';
  const q = useGet<List>('/suppliers');
  const items = useItems('raw');
  return (
    <>
      <Title>Suppliers</Title>
      <Show of={q}>{(d) => <>{d.data.map((s) => (
        <Card key={s.id} title={s.name} action={<span className="text-soft">{s.email}, usually {s.lead_days} days</span>}>
          <Table head={['Item', 'Sold by', 'Price', 'Smallest order']}>{s.items.map((i: Row) => <tr key={i.item_id}><td className="font-semibold">{i.name}</td><td>{i.unit}{Number(i.factor) !== 1 && ` = ${num(i.factor)} ${i.base_unit}`}</td><td>{money(i.price)}</td><td>{num(i.min_qty)} {i.unit}</td></tr>)}</Table>
          {buyer && <div className="mt-4"><AddForm title="Add an item or change a price" path={`/suppliers/${s.id}/items`} method="PUT" inputs={[{ name: 'itemId', label: 'Item', options: items.map((i) => [i.id, `${i.name} (${i.unit})`]) }, { name: 'unit', label: 'Sold by (for example box)' }, { name: 'price', label: 'Price for one', type: 'number' }, { name: 'minQty', label: 'Smallest order', type: 'number', value: 1 }]} /></div>}
        </Card>))}</>}</Show>
      {buyer && <Card><AddForm title="Add a supplier" path="/suppliers" inputs={[{ name: 'name', label: 'Name' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'leadDays', label: 'Days from order to delivery', type: 'number' }]} /></Card>}
    </>
  );
}
