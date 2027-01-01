'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useEffect, useState } from 'react';
import { ROLE, useSession } from '@/components/shell';
import { Button, Card, Field, Problem } from '@/components/ui';
import { login, type Role, type User } from '@/lib/api';

const DEMO: [Role, string][] = [['buyer', 'orders material'], ['supplier', 'promises delivery dates'], ['warehouse', 'receives, moves and sends goods'], ['planner', 'decides what is made'], ['quality', 'releases or stops batches'], ['finance', 'approves money and corrections'], ['admin', 'looks after people and problems']];

function Login() {
  const { user, setUser } = useSession();
  const router = useRouter();
  const next = useSearchParams().get('next');
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  // Only go to a page of this site, never to an outside address.
  useEffect(() => { if (user) router.replace(next && /^\/[a-z]/.test(next) ? next : '/'); }, [user, next, router]);
  const run = async (work: Promise<User>) => {
    setBusy(true); setError(undefined);
    try { setUser(await work); } catch (e) { setError(e); setBusy(false); }
  };
  const bind = (k: keyof typeof form) => ({ value: form[k], onChange: (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value }) });
  return (
    <div className="mx-auto max-w-5xl space-y-6 pt-4">
      <h1 className="max-w-2xl text-5xl">From the supplier to the customer, every batch has a name.</h1>
      <div className="grid items-start gap-5 md:grid-cols-2">
        <Card title="Sign in">
          <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); run(login(form.email, form.password)); }}>
            <Field label="Email"><input type="email" required autoComplete="username" {...bind('email')} /></Field>
            <Field label="Password"><input type="password" required autoComplete="current-password" {...bind('password')} /></Field>
            <Problem error={error} />
            <Button type="submit" busy={busy} className="w-full">Sign in</Button>
          </form>
        </Card>
        <Card title="Try it as">
          <ul className="divide-y divide-line">
            {DEMO.map(([role, what]) => <li key={role}><button type="button" disabled={busy} className="flex w-full flex-wrap justify-between gap-x-3 py-2.5 text-left hover:bg-floor" onClick={() => run(login(`${role}@demo.test`, 'Demo@1234'))}><b className="font-semibold text-main">{ROLE[role]}</b><span className="text-soft">{what}</span></button></li>)}
          </ul>
        </Card>
      </div>
    </div>
  );
}
export default function Page() { return <Suspense><Login /></Suspense>; }
