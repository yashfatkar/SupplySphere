'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent } from 'react';
import { api, ApiError, type Row } from '@/lib/api';
import { Button, Field, Problem } from './ui';

export type Input = { name: string; label: string; type?: string; options?: [string, string][]; optional?: boolean; /** Send null when empty. */ nullable?: boolean; value?: string | number };

/** A small form. The server checks the values and its messages show under each field. */
export function AddForm({ title, path, method = 'POST', inputs, extra = {}, open, button = 'Save', done }: { title: string; path: string; method?: string; inputs: Input[]; extra?: object; open?: boolean; button?: string; done?: (saved: Row) => void }) {
  const client = useQueryClient();
  const save = useMutation({ mutationFn: (body: object) => api(path, method, body), onSuccess: () => client.invalidateQueries() });
  const fields = save.error instanceof ApiError ? save.error.fields : {};
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body: Record<string, unknown> = { ...extra };
    for (const i of inputs) {
      const v = String(new FormData(form).get(i.name) ?? '');
      if (v === '' && i.optional) continue;
      if (v === '' && i.nullable) { body[i.name] = null; continue; }
      body[i.name] = i.type === 'number' ? Number(v) : v === 'true' ? true : v === 'false' ? false : v;
    }
    save.mutate(body, { onSuccess: (saved) => { form.reset(); done?.(saved); } });
  };
  return (
    <details open={open} className="border-t border-line pt-4 first:border-0 first:pt-0"><summary className="cursor-pointer font-semibold text-main">{title}</summary>
      <form className="mt-4 grid items-start gap-4 sm:grid-cols-2" onSubmit={submit}>
        {inputs.map((i) => <div key={i.name} className={i.type === 'textarea' ? 'sm:col-span-2' : ''}><Field label={i.label} error={fields[i.name]}>{i.options ? <select name={i.name} defaultValue={i.value} required={!i.optional && !i.nullable}>{i.options.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select> : i.type === 'textarea' ? <textarea name={i.name} rows={3} defaultValue={i.value} required={!i.optional} /> : <input name={i.name} type={i.type ?? 'text'} step={i.type === 'number' ? 'any' : undefined} defaultValue={i.value} required={!i.optional} />}</Field></div>)}
        <div className="space-y-3 sm:col-span-2"><Problem error={save.error} />{save.isSuccess && <p role="status" className="text-go">Saved.</p>}<Button type="submit" busy={save.isPending}>{button}</Button></div>
      </form>
    </details>
  );
}
