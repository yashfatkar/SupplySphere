'use client';
import { useState } from 'react';
import { AddForm } from '@/components/add-form';
import { ListOf, To, usePlaces, useSend } from '@/components/data';
import { NewWork } from '@/components/new-work';
import { useSession } from '@/components/shell';
import { Button, Card, Problem, Status, Title } from '@/components/ui';
import { day, num, time } from '@/lib/api';

export default function Production() {
  const role = useSession().user!.role;
  const [open, setOpen] = useState(false);
  const places = usePlaces();
  const send = useSend();
  const floor = ['planner', 'warehouse'].includes(role);
  return (
    <>
      <Title action={role === 'planner' && <Button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close' : 'New work order'}</Button>}>Work orders</Title>
      {open && <Card title="New work order"><NewWork /></Card>}
      <Card><ListOf path="/work-orders" every={10_000} states={['planned', 'released', 'in_progress', 'done']} head={['Order', 'Make', 'Line', 'Ready on', 'Made', 'Status']} row={(w) => (
        <tr key={w.id}><td><To href={`/work-order?id=${w.id}`}>{w.code}</To></td><td>{num(w.qty)} × {w.name}</td><td>{w.line}<br /><span className="text-sm text-soft">{w.warehouse}</span></td><td className="whitespace-nowrap">{day(w.due_on)}</td><td>{w.percent} %</td><td><Status value={w.status} /> {w.late && <Status value="late" />}</td></tr>)} /></Card>
      <Card title="Lines that stood still">
        <Problem error={send.error} />
        <ListOf path="/downtimes" query={{ pageSize: '10' }} head={['Line', 'Why', 'From', 'To', '']} row={(d) => <tr key={d.id}><td className="font-semibold">{d.line}<br /><span className="text-sm font-normal text-soft">{d.warehouse}</span></td><td>{d.reason}{d.note && `: ${d.note}`}</td><td>{time(d.started_at)}</td><td>{d.ended_at ? time(d.ended_at) : <b className="text-stop">still stopped</b>}</td><td>{!d.ended_at && floor && <Button busy={send.busy} onClick={() => send.run(`/downtimes/${d.id}/end`)}>It runs again</Button>}</td></tr>} empty="No stops." />
        {floor && <div className="mt-5"><AddForm title="A line has stopped" path="/downtimes" inputs={[{ name: 'lineId', label: 'Line', options: places.flatMap((p) => (p.lines ?? []).map((l): [string, string] => [l.id, `${l.name}, ${p.code}`])) }, { name: 'reason', label: 'Why', options: ['Machine problem', 'No material', 'No people', 'Cleaning', 'Power cut'].map((r) => [r, r]) }, { name: 'note', label: 'Note (optional)', optional: true }]} /></div>}
      </Card>
    </>
  );
}
