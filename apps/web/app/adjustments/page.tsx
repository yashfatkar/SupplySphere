'use client';
import { BatchLink, ListOf, useSend } from '@/components/data';
import { useSession } from '@/components/shell';
import { Button, Card, Problem, Status, Title } from '@/components/ui';
import { money, num, time } from '@/lib/api';

export default function Adjustments() {
  const finance = useSession().user!.role === 'finance';
  const send = useSend();
  return (
    <>
      <Title>Stock corrections</Title>
      <p className="max-w-3xl text-lg">Sometimes a count shows another number than the computer. Small differences are booked at once. Large ones need a yes from finance.</p>
      <Problem error={send.error} />
      <Card><ListOf path="/adjustments" states={['waiting', 'booked', 'refused']} head={['Number', 'Batch', 'Difference', 'Value', 'Reason', 'Asked by', 'Status']} row={(a) => <tr key={a.id}><td className="font-semibold">{a.code}<br /><span className="text-sm font-normal text-soft">{time(a.created_at)}</span></td><td><BatchLink id={a.batch_id} code={a.batch} /><br />{a.name}, {a.bin}</td><td className={`whitespace-nowrap font-semibold ${Number(a.qty) < 0 ? 'text-stop' : 'text-go'}`}>{Number(a.qty) > 0 && '+'}{num(a.qty)} {a.unit}</td><td>{money(a.value)}</td><td>{a.reason}</td><td>{a.requested_by}</td><td><Status value={a.status} />{a.decided_by && <p className="text-sm text-soft">{a.decided_by}</p>}{finance && a.status === 'waiting' && <div className="mt-2 flex gap-2"><Button busy={send.busy} onClick={() => send.run(`/adjustments/${a.id}/decision`, { approve: true })}>Accept</Button><Button tone="danger" busy={send.busy} onClick={() => send.run(`/adjustments/${a.id}/decision`, { approve: false })}>Refuse</Button></div>}</td></tr>} empty="No corrections." /></Card>
    </>
  );
}
