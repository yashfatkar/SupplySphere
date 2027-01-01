'use client';
import { Amount, BatchLink, ById, Show, useGet, useSend } from '@/components/data';
import { useSession } from '@/components/shell';
import { Button, Card, Facts, Problem, Table, Title } from '@/components/ui';
import { day, num, type Row, time } from '@/lib/api';

function Detail({ id }: { id: string }) {
  const role = useSession().user!.role;
  const q = useGet(`/orders/${id}`, { every: 3000 });
  const send = useSend();
  const act = (step: string) => () => send.run(`/orders/${id}/${step}`);
  return (
    <Show of={q}>{(o) => {
      const ready = o.lines.every((l: Row) => Number(l.free) >= Number(l.qty));
      const batches: Row[] = o.sent.length ? o.sent : o.kept;
      return (
        <>
          <Title code={o.customer} status={o.status} late={o.late} action={<>
            {role === 'warehouse' && o.status === 'open' && <Button busy={send.busy} onClick={act('pack')}>Pack the order</Button>}{role === 'warehouse' && o.status === 'packed' && <><Button busy={send.busy} disabled={!o.tracking} onClick={act('send')}>Hand over to the carrier</Button><Button tone="plain" busy={send.busy} onClick={act('unpack')}>Open it again</Button></>}
            {['warehouse', 'admin'].includes(role) && o.status === 'sent' && <Button tone="plain" busy={send.busy} onClick={() => send.run(`/sandbox/orders/${id}/delivered`)}>Play the delivery (sandbox)</Button>}{role === 'planner' && o.status === 'open' && <Button tone="danger" busy={send.busy} onClick={() => confirm(`Cancel ${o.code}?`) && act('cancel')()}>Cancel</Button>}</>}>{o.code}</Title>
          <Problem error={send.error} />
          {o.status === 'packed' && !o.tracking && <p role="status" className="rounded border border-hold bg-hold/20 px-4 py-3">{o.job?.last_error ? 'The carrier did not answer. We try again by ourselves.' : 'Waiting for the tracking number of the carrier…'}</p>}
          <Card><Facts list={[['Order number of the customer', o.reference], ['Address', o.address], ['From', o.warehouse], ['Send by', day(o.due_on)], ['Tracking', o.tracking], ['Sent', o.sent_at && time(o.sent_at)], ['Delivered', o.delivered_at && time(o.delivered_at)]]} /></Card>
          <Card title="Goods">{o.status === 'open' && <p className={`mb-3 font-semibold ${ready ? 'text-go' : 'text-stop'}`}>{ready ? 'Ready: everything is in stock and released.' : 'Not ready yet: there is not enough released stock.'}</p>}
            <Table head={['Item', 'Ordered', ...(o.status === 'open' ? ['Free', 'Waits for quality'] : [])]}>{o.lines.map((l: Row) => <tr key={l.item_id}><td className="font-semibold">{l.name}</td><td><Amount v={l.qty} unit={l.unit} /></td>{o.status === 'open' && <><td className={Number(l.free) < Number(l.qty) ? 'font-semibold text-stop' : ''}>{num(l.free)}</td><td>{num(l.hold)}</td></>}</tr>)}</Table></Card>
          {batches.length > 0 && <Card title={o.sent.length ? 'Batches in this delivery' : 'Take these batches'}><Table head={['Batch', 'Item', 'Quantity', 'Bin']}>{batches.map((b) => <tr key={b.batch_id + b.bin}><td><BatchLink id={b.batch_id} code={b.batch} /></td><td>{b.name}</td><td><Amount v={b.qty} unit={b.unit} /></td><td>{b.bin ?? '–'}</td></tr>)}</Table></Card>}
        </>
      );
    }}</Show>
  );
}
export default function Page() { return <ById>{(id) => <Detail id={id} />}</ById>; }
