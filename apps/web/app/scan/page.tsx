'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Amount, BatchLink } from '@/components/data';
import { Button, Card, Empty, Problem, Status, Table, Title } from '@/components/ui';
import { api, type Row } from '@/lib/api';

const PATH: Record<string, string> = { batch: '/batch', work_order: '/work-order', purchase_order: '/purchase', order: '/customer-order' };
declare global { interface Window { BarcodeDetector?: new (o: { formats: string[] }) => { detect(v: HTMLVideoElement): Promise<{ rawValue: string }[]> } } }

export default function Scan() {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [bin, setBin] = useState<Row>();
  const [error, setError] = useState<unknown>();
  const [camera, setCamera] = useState(false);
  const [can, setCan] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const look = async (text: string) => {
    setError(undefined); setBin(undefined); setCamera(false);
    try {
      const r = await api(`/scan/${encodeURIComponent(text.trim())}`);
      if (r.type === 'bin') setBin(r); else router.push(`${PATH[r.type]}?id=${r.id}`);
    } catch (e) { setError(e); }
    setCode(''); field.current?.focus();
  };
  useEffect(() => { setCan(!!window.BarcodeDetector && !!navigator.mediaDevices); field.current?.focus(); }, []);
  useEffect(() => {
    if (!camera) return;
    let stream: MediaStream | undefined, timer: ReturnType<typeof setInterval> | undefined, off = false;
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(async (s) => {
      stream = s;
      if (off || !video.current) return s.getTracks().forEach((t) => t.stop());
      video.current.srcObject = s; await video.current.play();
      const reader = new window.BarcodeDetector!({ formats: ['qr_code', 'code_128', 'code_39'] });
      timer = setInterval(async () => { const [hit] = await reader.detect(video.current!).catch(() => []); if (hit && !off) { off = true; look(hit.rawValue); } }, 300);
    }).catch(() => { setCamera(false); setError(new Error('camera')); });
    return () => { off = true; clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [camera]); // eslint-disable-line
  return (
    <>
      <Title>Scan</Title>
      <Card>
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e: FormEvent) => { e.preventDefault(); look(code); }}>
          <div className="w-full sm:w-96"><label htmlFor="code" className="mb-1 block font-medium">Code on the label</label><input id="code" ref={field} required autoComplete="off" autoCapitalize="characters" className="min-h-16 w-full rounded border-2 border-ink px-4 font-head text-3xl uppercase" value={code} onChange={(e) => setCode(e.target.value)} /></div>
          <Button type="submit" className="min-h-16">Open</Button>{can && <Button tone="plain" className="min-h-16" onClick={() => setCamera(!camera)}>{camera ? 'Stop the camera' : 'Use the camera'}</Button>}
        </form>
        <p className="mt-3 text-soft">A hand scanner types the code by itself. Try PUN-A2 (a bin), or a batch, work order or purchase order.</p>
        {camera && <video ref={video} muted playsInline className="mt-4 w-full max-w-md rounded bg-ink" />}
        <div className="mt-4">{error instanceof Error && error.message === 'camera' ? <p role="alert" className="text-stop">The camera is not allowed. Type the code instead.</p> : <Problem error={error} />}</div>
      </Card>
      {bin && <Card title={`Bin ${bin.code}`}>{bin.inside.length ? <Table head={['Batch', 'Item', 'Quantity', 'Status']}>{bin.inside.map((b: Row) => <tr key={b.id}><td><BatchLink id={b.id} code={b.code} /></td><td>{b.name}</td><td><Amount v={b.qty} unit={b.unit} /></td><td><Status value={b.status} /></td></tr>)}</Table> : <Empty>This bin is empty.</Empty>}</Card>}
    </>
  );
}
