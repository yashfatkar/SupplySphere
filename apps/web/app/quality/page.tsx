'use client';
import { Amount, ListOf, To } from '@/components/data';
import { Card, Status, Title } from '@/components/ui';
import { time } from '@/lib/api';

export default function Quality() {
  return (
    <>
      <Title>Quality checks</Title>
      <p className="max-w-3xl text-lg">New goods and finished pieces stay on hold until they are checked. Nobody can use or send them before.</p>
      <Card><ListOf path="/inspections" every={10_000} states={['open', 'passed', 'failed']} head={['Check', 'Batch', 'Quantity', 'Why', 'Since', 'Status']} row={(q) => <tr key={q.id}><td><To href={`/inspection?id=${q.id}`}>{q.code}</To></td><td>{q.name}<br /><span className="text-sm text-soft">{q.batch}</span></td><td><Amount v={q.qty} unit={q.unit} /></td><td>{q.why}</td><td className="whitespace-nowrap">{time(q.created_at)}</td><td><Status value={q.status} /></td></tr>} /></Card>
    </>
  );
}
