'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { ApiError, logout, renew, type Role, type User } from '@/lib/api';
import { Loading } from './ui';

export const ROLE: Record<Role, string> = { buyer: 'Procurement officer', supplier: 'Supplier', warehouse: 'Warehouse operator', planner: 'Production planner', quality: 'Quality inspector', finance: 'Finance officer', admin: 'Administrator' };
const Session = createContext<{ user: User | null; setUser: (u: User | null) => void }>({ user: null, setUser: () => {} });
export const useSession = () => useContext(Session);

const INSIDE: Role[] = ['buyer', 'warehouse', 'planner', 'quality', 'finance', 'admin'];
const PAGES: [path: string, name: string, roles: Role[]][] = [
  ['/', 'Start', ['supplier', ...INSIDE]],
  ['/purchasing', 'Purchase orders', ['buyer', 'supplier', 'warehouse', 'planner', 'finance', 'admin']],
  ['/suppliers', 'Suppliers', ['buyer', 'planner', 'finance', 'admin']],
  ['/scan', 'Scan', ['warehouse', 'quality', 'planner']],
  ['/stock', 'Stock', INSIDE],
  ['/items', 'Items and recipes', INSIDE],
  ['/plan', 'What to buy and make', ['planner', 'buyer', 'admin']],
  ['/production', 'Work orders', INSIDE],
  ['/quality', 'Quality checks', INSIDE],
  ['/dispatch', 'Customer orders', INSIDE],
  ['/adjustments', 'Stock corrections', ['warehouse', 'finance', 'admin']],
  ['/reports', 'Reports', ['finance', 'planner', 'buyer', 'admin']],
  ['/problems', 'Problems', ['admin', 'buyer']],
  ['/people', 'People', ['admin']],
  ['/audit', 'Activity', ['admin']],
  ['/messages', 'Messages', ['supplier', ...INSIDE]],
];
/** Pages that open from a list. They have the same rights as the list. */
const PARENT: Record<string, string> = { '/purchase': '/purchasing', '/batch': '/stock', '/item': '/items', '/work-order': '/production', '/inspection': '/quality', '/customer-order': '/dispatch' };

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status < 500), staleTime: 2000 } },
  }));
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => { renew().then((u) => { setUser(u); setReady(true); }); }, []);
  return (
    <QueryClientProvider client={client}>
      <Session.Provider value={{ user, setUser }}><Frame ready={ready}>{children}</Frame></Session.Provider>
    </QueryClientProvider>
  );
}

function Frame({ ready, children }: { ready: boolean; children: ReactNode }) {
  const { user } = useSession();
  const path = usePathname().replace(/\/$/, '') || '/';
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const active = PARENT[path] ?? path;
  const roles = PAGES.find(([p]) => p === active)?.[2];
  const allowed = path === '/login' || !roles || (!!user && roles.includes(user.role));

  useEffect(() => {
    if (ready && !allowed) router.replace(user ? '/' : path === '/' ? '/login' : `/login?next=${encodeURIComponent(path + location.search)}`);
  }, [ready, allowed, user, path, router]);
  useEffect(() => setOpen(false), [path]);

  const main = <main id="main" className="min-w-0 flex-1 space-y-5 px-4 py-6 lg:px-8">{ready && allowed ? children : <Loading />}</main>;
  const logo = (
    <Link href="/" className="flex items-center gap-2 font-head text-2xl font-semibold text-white">
      <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><path d="M2 2h22v22H2z" fill="#f2c230" /><path d="M6 6v14M9 6v14M12 6v14h2V6zM17 6v14M20 6v14" stroke="#17212b" strokeWidth="1.6" fill="#17212b" /></svg>
      SupplySphere
    </Link>
  );
  if (!user) return <><header className="bg-steel px-4 py-4 lg:px-8">{logo}</header>{main}</>;
  return (
    <div className="lg:flex lg:min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only">Skip to content</a>
      <header className="bg-steel text-white lg:sticky lg:top-0 lg:h-screen lg:w-60 lg:shrink-0 lg:overflow-y-auto">
        <div className="flex items-center justify-between px-4 py-4">{logo}<button type="button" className="min-h-11 rounded border border-white/40 px-4 lg:hidden" aria-expanded={open} onClick={() => setOpen(!open)}>Menu</button></div>
        <div className={`${open ? '' : 'hidden'} pb-4 lg:block`}>
          <nav aria-label="Main">
            {PAGES.filter(([, , r]) => r.includes(user.role)).map(([p, name]) => (
              <Link key={p} href={p} aria-current={active === p ? 'page' : undefined} className="block border-l-4 border-transparent px-4 py-2 text-white/85 hover:bg-white/10 hover:text-white aria-[current=page]:border-hold aria-[current=page]:bg-white/10 aria-[current=page]:font-semibold aria-[current=page]:text-white">{name}</Link>
            ))}
          </nav>
          <div className="mt-4 border-t border-white/20 px-4 pt-4"><p className="font-semibold">{user.name}</p><p className="text-white/75">{ROLE[user.role]}</p>
            <button type="button" className="mt-2 min-h-11 underline underline-offset-4" onClick={async () => { await logout(); location.href = '/login'; }}>Sign out</button></div>
        </div>
      </header>
      {main}
    </div>
  );
}
