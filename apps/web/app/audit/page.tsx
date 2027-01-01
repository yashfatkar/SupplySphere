'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, Empty, input, Loading, Pager, Problem, Table, Title } from '@/components/ui';
import { api, type List, time } from '@/lib/api';

export default function Audit() {
  const [f, setF] = useState({ search: '', page: 1 });
  const q = useQuery({ queryKey: ['audit', f], queryFn: () => api<List>(`/admin/audit?${new URLSearchParams({ search: f.search, page: String(f.page) })}`), placeholderData: (old) => old });
  return (
    <>
      <Title>Activity</Title>
      <p className="max-w-2xl text-lg">Every important step, with the person and time. Lines can be added, but nobody can change or delete them.</p>
      <Card>
        <input aria-label="Search" placeholder="Step, person or record number" className={`${input} mb-5 sm:max-w-sm`} value={f.search} onChange={(e) => setF({ search: e.target.value, page: 1 })} />
        <Problem error={q.error} retry={q.refetch} />
        {q.isPending ? <Loading /> : !q.data?.data.length ? <Empty>Nothing found.</Empty> : <><Table head={['Time', 'Person', 'Step', 'Details']}>{q.data.data.map((a) => <tr key={a.id}><td className="whitespace-nowrap">{time(a.at)}</td><td>{a.actor}<br /><span className="text-sm text-soft">{a.actor_role}</span></td><td className="font-semibold">{a.action}</td><td className="break-all text-sm">{Object.entries(a.data).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ')}</td></tr>)}</Table><Pager {...q.data} go={(page) => setF({ ...f, page })} /></>}
      </Card>
    </>
  );
}
