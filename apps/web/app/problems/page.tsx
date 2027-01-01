'use client';
import { Show, To, useGet, useSend } from '@/components/data';
import { useSession } from '@/components/shell';
import { Button, Card, Empty, Problem, Table, Title } from '@/components/ui';
import { type List, num, type Row, time } from '@/lib/api';

function StockCheck() {
  const q = useGet('/admin/stock-check');
  return (
    <Card title="Does the stock agree with the ledger?" action={<Button tone="plain" busy={q.isFetching} onClick={() => q.refetch()}>Check again</Button>}>
      <Show of={q}>{(c) => !c.balance.length && !c.reserved.length ? <p role="status" className="text-lg font-semibold text-go">Yes. {num(c.lines)} ledger lines were added up, and every bin agrees.</p> : <><p role="alert" className="mb-3 font-semibold text-stop">No. Stop work with these batches and count them.</p><Table head={['Batch', 'Bin', 'Stock says', 'Ledger or orders say']}>{[...c.balance, ...c.reserved].map((b: Row, n: number) => <tr key={n}><td className="font-semibold">{b.batch}</td><td>{b.bin}</td><td>{num(b.balance ?? b.reserved)}</td><td>{num(b.ledger ?? b.orders)}</td></tr>)}</Table></>}</Show>
    </Card>
  );
}
export default function Problems() {
  const admin = useSession().user!.role === 'admin';
  const jobs = useGet<List>('/jobs/failed', { every: 10_000 });
  const send = useSend();
  return (
    <>
      <Title>Problems</Title>
      {admin && <StockCheck />}
      <Card title="Messages to suppliers and the carrier that failed"><Problem error={send.error} />
        <Show of={jobs}>{(d) => d.data.length ? <Table head={['For', 'What', 'Problem', 'Since', '']}>{d.data.map((j) => <tr key={j.id}><td><To href={j.purchase_id ? `/purchase?id=${j.purchase_id}` : `/customer-order?id=${j.order_id}`}>{j.code}</To></td><td>{j.kind === 'shipment' ? 'Book a parcel' : 'Send the order'}</td><td>{j.last_error} ({j.attempts} tries)</td><td>{time(j.created_at)}</td><td><Button busy={send.busy} onClick={() => send.run(`/jobs/${j.id}/retry`)}>Try again</Button></td></tr>)}</Table> : <Empty>All messages were sent.</Empty>}</Show></Card>
    </>
  );
}
