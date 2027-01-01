'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ROLE, useSession } from '@/components/shell';
import { usePlaces, useGet, useSend } from '@/components/data';
import { Button, Card, Field, Loading, Pager, Problem, Table, Title } from '@/components/ui';
import { api, ApiError, type List, money, type Role } from '@/lib/api';

const PLACES: Role[] = ['warehouse', 'planner', 'quality'];
function Add() {
  const places = usePlaces();
  const suppliers = useGet<List>('/suppliers').data?.data ?? [];
  const send = useSend();
  const [f, setF] = useState({ name: '', email: '', password: '', role: 'warehouse' as Role, limit: '0', supplierId: '' });
  const [mine, setMine] = useState<string[]>([]);
  const bind = (k: keyof typeof f) => ({ value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  const fields = send.error instanceof ApiError ? send.error.fields : {};
  return (
    <form className="grid items-start gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); send.run('/admin/users', { name: f.name, email: f.email, password: f.password, role: f.role, ...(PLACES.includes(f.role) ? { warehouseIds: mine } : {}), ...(f.role === 'supplier' ? { supplierId: f.supplierId } : {}), ...(['buyer', 'finance'].includes(f.role) ? { approvalLimit: Number(f.limit) } : {}) }, () => setF({ ...f, name: '', email: '', password: '' })); }}>
      <Field label="Name" error={fields.name}><input required {...bind('name')} /></Field><Field label="Email" error={fields.email}><input type="email" required {...bind('email')} /></Field><Field label="First password" error={fields.password}><input type="password" required minLength={8} autoComplete="new-password" {...bind('password')} /></Field>
      <Field label="Role"><select {...bind('role')}>{Object.entries(ROLE).map(([r, n]) => <option key={r} value={r}>{n}</option>)}</select></Field>
      {f.role === 'supplier' && <Field label="Works for"><select required {...bind('supplierId')}><option value="">Choose</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>}
      {['buyer', 'finance'].includes(f.role) && <Field label="May approve orders up to (INR)"><input type="number" min="0" required {...bind('limit')} /></Field>}
      {PLACES.includes(f.role) && <fieldset><legend className="mb-1 font-medium">Works in</legend>{places.map((p) => <label key={p.id} className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5" checked={mine.includes(p.id)} onChange={(e) => setMine(e.target.checked ? [...mine, p.id] : mine.filter((x) => x !== p.id))} />{p.name}</label>)}</fieldset>}
      <div className="space-y-3 sm:col-span-2"><Problem error={send.error} /><Button type="submit" busy={send.busy}>Add the account</Button></div>
    </form>
  );
}

export default function People() {
  const me = useSession().user!;
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const users = useQuery({ queryKey: ['users', page], queryFn: () => api<List>(`/admin/users?page=${page}`) });
  const change = useMutation({ mutationFn: ([id, active]: [string, boolean]) => api(`/admin/users/${id}`, 'PATCH', { active }), onSettled: () => client.invalidateQueries() });
  return (
    <>
      <Title>People</Title>
      <Card>
        <Problem error={users.error ?? change.error} />
        {users.isPending ? <Loading /> : users.data && <><Table head={['Name', 'Email', 'Role', 'Works in', 'Status', '']}>{users.data.data.map((u) => <tr key={u.id}><td className="font-semibold">{u.name}</td><td>{u.email}</td><td>{ROLE[u.role as Role]}</td><td>{u.supplier ?? u.warehouses ?? (Number(u.approval_limit) ? `May approve up to ${money(u.approval_limit)}` : 'Everywhere')}</td><td>{u.active ? 'Active' : 'Blocked'}</td><td>{u.id !== me.id && <Button tone="plain" onClick={() => change.mutate([u.id, !u.active])}>{u.active ? 'Block' : 'Unblock'}</Button>}</td></tr>)}</Table><Pager {...users.data} go={setPage} /></>}
      </Card>
      <Card title="Add an account"><Add /></Card>
    </>
  );
}
