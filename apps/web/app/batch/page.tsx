'use client';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { AddForm } from '@/components/add-form';
import { Amount, BatchLink, ById, Show, To, useGet, usePlaces } from '@/components/data';
import { useSession } from '@/components/shell';
import { Button, Card, Empty, Facts, Status, Table, Title } from '@/components/ui';
import { day, num, type Row, time } from '@/lib/api';

const WHY: Record<string, string> = { receipt: 'Arrived', issue: 'To production', output: 'Made', move: 'Moved', adjust: 'Corrected', dispatch: 'Sent to a customer' };

/** The sticker for the box. The code can be read by a phone or a hand scanner. */
function Label({ b }: { b: Row }) {
  const [src, setSrc] = useState('');
  useEffect(() => { QRCode.toDataURL(b.code, { margin: 1, width: 220, errorCorrectionLevel: 'M' }).then(setSrc); }, [b.code]);
  return (
    <div className="flex w-fit items-center gap-4 rounded border-2 border-ink bg-white p-3">
      {src && <img src={src} alt={`QR code for ${b.code}`} width={104} height={104} />}
      <div><p className="font-head text-3xl font-semibold leading-none">{b.code}</p><p className="mt-2 font-semibold">{b.name}</p><p className="text-sm">{b.sku}{b.supplier_lot && `, lot ${b.supplier_lot}`}</p></div>
    </div>
  );
}

function Detail({ id }: { id: string }) {
  const role = useSession().user!.role;
  const q = useGet(`/batches/${id}`);
  const places = usePlaces();
  return (
    <Show of={q}>{(b) => (
      <>
        <Title code={b.name} status={b.status} action={<Button tone="plain" onClick={() => print()}>Print the label</Button>}>{b.code}</Title>
        <div className="grid items-start gap-5 *:min-w-0 lg:grid-cols-[auto_1fr]"><Label b={b} />
          <Card><Facts list={[['From supplier', b.supplier], ['Lot of the supplier', b.supplier_lot], ['Purchase order', b.purchase_id && role !== 'quality' && <To href={`/purchase?id=${b.purchase_id}`}>{b.purchase}</To>], ['Made in', b.work_order_id && <To href={`/work-order?id=${b.work_order_id}`}>{b.work_order}</To>], ['Since', day(b.created_at)], ['Good until', b.expires_on && day(b.expires_on)]]} /></Card></div>
        <Card title="Where it is now">{b.places.length ? <Table head={['Bin', 'Quantity', 'Kept for orders']}>{b.places.map((p: Row) => <tr key={p.bin_id}><td className="font-semibold">{p.bin}</td><td><Amount v={p.qty} unit={b.unit} /></td><td>{num(p.reserved)}</td></tr>)}</Table> : <Empty>Nothing is left in the stock.</Empty>}
          {b.kept.length > 0 && <p className="mt-3">Kept for {b.kept.map((k: Row) => `${k.code} (${num(k.qty)})`).join(', ')}.</p>}
          {role === 'warehouse' && b.places.length > 0 && <div className="mt-5 space-y-4">{b.places.map((p: Row) => <div key={p.bin_id} className="space-y-4">
            <AddForm title={`Move from ${p.bin}`} path="/stock/move" extra={{ batchId: id, fromBinId: p.bin_id }} button="Move" inputs={[{ name: 'toBinId', label: 'To bin', options: (places.find((w) => w.id === p.warehouse_id)?.bins ?? []).filter((x) => x.id !== p.bin_id).map((x) => [x.id, x.code]) }, { name: 'qty', label: `How many ${b.unit}`, type: 'number' }]} />
            <AddForm title={`Count again in ${p.bin}`} path="/stock/adjust" extra={{ batchId: id, binId: p.bin_id }} button="Book the count" inputs={[{ name: 'counted', label: `How many ${b.unit} are really there`, type: 'number' }, { name: 'reason', label: 'Why is it different?' }]} /></div>)}</div>}
        </Card>
        {role === 'quality' && b.status === 'released' && <Card><AddForm title="Stop this batch" path={`/batches/${id}/hold`} button="Put on hold" inputs={[{ name: 'reason', label: 'What is wrong?' }]} /></Card>}
        <div className="grid items-start gap-5 *:min-w-0 xl:grid-cols-2">
          <Card title="What is inside">{b.from.length ? <Table head={['Batch', 'Item', 'From']}>{[...b.from].sort((x: Row, y: Row) => x.level - y.level).map((x: Row) => <tr key={x.id}><td style={{ paddingLeft: (x.level - 1) * 20 }}><BatchLink id={x.id} code={x.code} /></td><td>{x.name}</td><td>{x.supplier ? `${x.supplier}, lot ${x.supplier_lot}` : x.work_order}</td></tr>)}</Table> : <Empty>This batch came from a supplier.</Empty>}</Card>
          <Card title="Where it went">{b.into.length || b.customers.length ? <><Table head={['Batch or order', 'What']}>{[...b.into].sort((x: Row, y: Row) => x.level - y.level).map((x: Row) => <tr key={x.id}><td style={{ paddingLeft: (x.level - 1) * 20 }}><BatchLink id={x.id} code={x.code} /></td><td>{x.name}</td></tr>)}{b.customers.map((c: Row) => <tr key={c.id + c.batch}><td><To href={`/customer-order?id=${c.id}`}>{c.code}</To></td><td>{num(c.qty)} to {c.customer}, {day(c.sent_at)}</td></tr>)}</Table></> : <Empty>Not used and not sent yet.</Empty>}</Card>
        </div>
        <Card title="Quality checks"><ul className="divide-y divide-line">{b.checks.map((c: Row) => <li key={c.id} className="flex flex-wrap items-center gap-3 py-2"><To href={`/inspection?id=${c.id}`}>{c.code}</To><span>{c.why}</span><Status value={c.status} /></li>)}</ul></Card>
        <Card title="Ledger"><p className="mb-3 text-soft">Every change of this batch. Lines are added and never changed.</p><Table head={['Time', 'What', 'Order', 'Bin', 'Quantity', 'Person']}>{b.ledger.map((l: Row) => <tr key={l.id}><td className="whitespace-nowrap">{time(l.at)}</td><td>{WHY[l.reason]}</td><td>{l.ref}</td><td>{l.bin}</td><td className={`font-semibold ${Number(l.qty) < 0 ? 'text-stop' : 'text-go'}`}>{Number(l.qty) > 0 && '+'}{num(l.qty)}</td><td>{l.actor}</td></tr>)}</Table></Card>
      </>
    )}</Show>
  );
}
export default function Page() { return <ById>{(id) => <Detail id={id} />}</ById>; }
