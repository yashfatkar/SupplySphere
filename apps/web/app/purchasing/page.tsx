'use client';
import { useState } from 'react';
import { ListOf, To } from '@/components/data';
import { NewOrder } from '@/components/new-purchase';
import { useSession } from '@/components/shell';
import { Button, Card, Status, Title } from '@/components/ui';
import { day, money } from '@/lib/api';

export default function Purchasing() {
  const user = useSession().user!;
  const [open, setOpen] = useState(false);
  return (
    <>
      <Title action={user.role === 'buyer' && <Button onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Close' : 'New order'}</Button>}>Purchase orders</Title>
      {open && <Card title="New order"><NewOrder /></Card>}
      <Card>
        <ListOf path="/purchase-orders" every={10_000} states={user.role === 'supplier' ? ['sent', 'confirmed', 'partly', 'received'] : ['waiting', 'sent', 'confirmed', 'partly', 'received']} head={['Order', 'Supplier', 'To', 'Total', 'Expected', 'Status']} row={(p) => (
          <tr key={p.id}><td><To href={`/purchase?id=${p.id}`}>{p.code}</To></td><td>{p.supplier}</td><td>{p.warehouse}</td><td className="whitespace-nowrap">{money(p.total)}</td><td className="whitespace-nowrap">{day(p.promised_on ?? p.expected_on)}</td><td><Status value={p.status} /> {p.late && <Status value="late" />}</td></tr>)} />
      </Card>
    </>
  );
}
