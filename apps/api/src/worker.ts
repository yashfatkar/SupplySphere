import { log } from './db.js';
import { runJobs } from './modules/jobs.js';
import { sendDueMessages } from './modules/notify.js';

/** Repeats some work until it is told to stop, and then finishes the current round first. */
function loop(name: string, work: () => Promise<unknown>, everyMs: number) {
  let stopped = false;
  let timer: NodeJS.Timeout;
  const round = async () => {
    await work().catch((err) => log({ level: 'error', msg: 'job failed', job: name, error: err.message }));
    if (!stopped) timer = setTimeout(() => { running = round(); }, everyMs);
  };
  let running = round();
  return async () => { stopped = true; clearTimeout(timer); await running; };
}

export function startWorker() {
  const stops = [loop('jobs', runJobs, 2000), loop('messages', () => sendDueMessages(), 2000)];
  return async () => { await Promise.all(stops.map((s) => s())); };
}
