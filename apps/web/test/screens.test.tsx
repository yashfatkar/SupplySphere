import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Dispatch from '@/app/dispatch/page';
import Inspection from '@/app/inspection/page';
import Scan from '@/app/scan/page';
import WorkOrder from '@/app/work-order/page';
import { StockBar } from '@/components/data';
import { NewOrder } from '@/components/new-purchase';
import { api, newKey, num } from '@/lib/api';

const me = { id: 'me', role: 'planner', name: 'Test Person' };
const push = vi.fn();
vi.mock('@/components/shell', () => ({ useSession: () => ({ user: me }) }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('id=x1'), useRouter: () => ({ push, replace: vi.fn() }) }));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const error = (status: number, message: string, more = {}) => json({ error: { code: 'X', message, ...more } }, status);
const calls: [url: string, init?: RequestInit][] = [];
let answer: (url: string, init?: RequestInit) => Response;
beforeEach(() => {
  calls.length = 0; push.mockClear(); answer = () => json({ data: [], page: 1, pageSize: 20, total: 0 });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => { calls.push([url, init]); return answer(url, init); });
});
afterEach(cleanup);
const show = (el: React.ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{el}</QueryClientProvider>);
const sent = (part: string) => calls.filter(([u, i]) => u.includes(part) && i?.method === 'POST').map(([, i]) => JSON.parse(String(i!.body ?? '{}')));
const places = { data: [{ id: 'w1', code: 'PUN-1', name: 'Pune', bins: [{ id: 'b1', code: 'PUN-A1' }, { id: 'b2', code: 'PUN-F1' }], lines: [] }] };

it('shows numbers without empty decimals, and makes good ids', () => {
  expect([num('100.000'), num('7.160'), num('164.487'), num(null)]).toEqual(['100', '7.16', '164.487', '0']);
  expect(newKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

it('says in words what a stock bar shows in colours', () => {
  render(<StockBar free="70" reserved="100" hold="0" rejected="50" unit="pc" />);
  expect(screen.getByRole('img', { name: '70 pc free, 100 pc kept for orders, 50 pc rejected' })).toBeTruthy();
});

it('sends a purchase order without a price, because the server knows it', async () => {
  answer = (u, i) => i?.method === 'POST' ? json({ id: 'p9' }, 201) : u.includes('/suppliers') ? json({ data: [{ id: 's1', name: 'Bright Bulbs', lead_days: 6, items: [{ item_id: 'i1', name: 'LED bulb', unit: 'box', factor: '50', base_unit: 'pc', price: '4500.00', min_qty: '2' }] }] }) : json(places);
  show(<NewOrder />);
  await screen.findByText('Bright Bulbs (6 days)');
  fireEvent.change(screen.getByLabelText('Supplier'), { target: { value: 's1' } });
  expect(screen.getByText(/for 1 box = 50 pc, at least 2/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('LED bulb, number of box'), { target: { value: '3' } });
  expect(screen.getByText('₹13,500')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Order' }));
  await waitFor(() => expect(push).toHaveBeenCalledWith('/purchase?id=p9'));
  expect(sent('/purchase-orders')).toEqual([{ supplierId: 's1', warehouseId: 'w1', lines: [{ itemId: 'i1', qty: 3 }] }]);
});

const work = { id: 'x1', code: 'WO-1', name: 'Desk lamp', qty: '10.000', unit: 'pc', status: 'planned', warehouse_id: 'w1', good: '0', scrap: '0', bom_version: 1, item_id: 'i', line: 'L', warehouse: 'PUN-1', due_on: '2030-01-01', kept: [], used: [], outputs: [],
  materials: [{ item_id: 'm1', name: 'LED bulb', unit: 'pc', needed: '10.000', issued: '0.000', reserved: '0', missing: '10', free: '4.000' }] };
it('warns before release, and shows why the server refused it', async () => {
  me.role = 'planner';
  answer = (u) => u.endsWith('/release') ? error(409, 'Not enough material: LED bulb (6 pc missing)') : u.includes('/work-orders/') ? json(work) : json(places);
  show(<WorkOrder />);
  expect((await screen.findByText(/not enough/)).textContent).toContain('4');
  fireEvent.click(screen.getByRole('button', { name: 'Release and keep materials' }));
  expect((await screen.findByRole('alert')).textContent).toContain('6 pc missing');
});

it('uses the same key again when the answer was lost, and a new key after it worked', async () => {
  me.role = 'warehouse';
  let fail = true;
  answer = (u) => { if (u.endsWith('/outputs')) { if (fail) { fail = false; throw new TypeError('offline'); } return json(work, 201); } return u.includes('/work-orders/') ? json({ ...work, status: 'in_progress' }) : json(places); };
  show(<WorkOrder />);
  const book = async () => { fireEvent.change(await screen.findByLabelText('Good pieces'), { target: { value: '5' } }); fireEvent.click(screen.getByRole('button', { name: 'Book' })); };
  await book();
  await screen.findByRole('alert');
  await book();
  await waitFor(() => expect((screen.getByLabelText('Good pieces') as HTMLInputElement).value).toBe(''));
  await book();
  await waitFor(() => expect(sent('/outputs')).toHaveLength(3));
  const keys = sent('/outputs').map((b) => b.requestKey);
  expect(keys[0]).toBe(keys[1]);
  expect(keys[2]).not.toBe(keys[1]);
  expect(sent('/outputs')[0].binId).toBe('b2'); // the bin for finished goods
});

it('shows a value outside the limits while the inspector types', async () => {
  me.role = 'quality';
  answer = () => json({ id: 'x1', code: 'QC-1', name: 'Stand', status: 'open', batch: 'BAT-1', batch_id: 'b', qty: '5', unit: 'pc', why: 'New goods', checks: [{ id: 'c1', name: 'Height', unit: 'cm', min: '41.000', max: '43.000' }], results: [] });
  show(<Inspection />);
  const field = await screen.findByLabelText('Height (41 to 43 cm)');
  fireEvent.change(field, { target: { value: '42' } });
  expect(screen.queryByText(/Outside the limits/)).toBeNull();
  fireEvent.change(field, { target: { value: '44' } });
  expect(screen.getByText(/Outside the limits/)).toBeTruthy();
});

it('opens the right page for a scanned code, and lists what is in a bin', async () => {
  answer = (u) => u.endsWith('/BAT-7') ? json({ type: 'batch', id: 'b7', code: 'BAT-7' }) : u.endsWith('/PUN-A1') ? json({ type: 'bin', id: 'b1', code: 'PUN-A1', inside: [{ id: 'b7', code: 'BAT-7', name: 'LED bulb', qty: '50.000', unit: 'pc', status: 'released' }] }) : error(404, 'This code was not found');
  show(<Scan />);
  const scan = (code: string) => { fireEvent.change(screen.getByLabelText('Code on the label'), { target: { value: code } }); fireEvent.click(screen.getByRole('button', { name: 'Open' })); };
  scan('BAT-7');
  await waitFor(() => expect(push).toHaveBeenCalledWith('/batch?id=b7'));
  scan('PUN-A1');
  expect(await screen.findByText('LED bulb')).toBeTruthy();
  scan('NOTHING');
  expect((await screen.findByRole('alert')).textContent).toContain('not found');
});

it('lists every wrong line of an imported file', async () => {
  me.role = 'planner';
  answer = (u) => u.includes('/orders/import') ? error(422, '2 lines have a problem. Nothing was saved.', { problems: [{ line: 3, message: 'sku: X is not one of our finished goods' }, { line: 5, message: 'qty: pieces must be whole' }] }) : u.includes('/warehouses') ? json(places) : json({ data: [], page: 1, pageSize: 20, total: 0 });
  show(<Dispatch />);
  fireEvent.click(screen.getByRole('button', { name: 'Import a file' }));
  await waitFor(() => expect(calls.some(([u]) => u.includes('/warehouses'))).toBe(true));
  fireEvent.change(screen.getByLabelText('CSV file'), { target: { files: [Object.assign(new Blob(['a']), { name: 'a.csv', text: async () => 'a' })] } });
  await waitFor(() => expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  expect((await screen.findByText('Line 5')).parentElement!.textContent).toContain('must be whole');
});

it('renews the sign-in once for several calls', async () => {
  let fresh = false;
  answer = (u) => { if (u.endsWith('/auth/refresh')) { fresh = true; return json({ accessToken: 't', user: me }); } return fresh ? json({ ok: true }) : error(401, 'Sign in'); };
  await Promise.all([api('/a'), api('/b'), api('/c')]);
  expect(calls.filter(([u]) => u.endsWith('/auth/refresh'))).toHaveLength(1);
});
