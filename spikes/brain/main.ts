// Spike 4: Kite's brain as one compiled Bun executable (or, bundled with --target=node, on Node for comparison).
// Loads the real src/main/ai providers, streams one answer, reads kite.db through bun:sqlite,
// then idles so memory and CPU at rest can be measured. Prints one line per event, then JSON.
//   kite-brain.exe [--idle 30] [--db <path to kite.db>]     (DEEPSEEK_API_KEY in the environment)
const mark: Record<string, number> = { boot: performance.now() }; // ms since process start
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const say = (event: string) => { mark[event] = performance.now(); console.log(`event ${event} ${mark[event].toFixed(1)}`); };
say('boot');

const [{ streamText }, { getModel }] = await Promise.all([import('ai'), import('../../src/main/ai/providers')]);
say('ready'); // providers loaded: the brain could answer now

const isBun = typeof Bun !== 'undefined';
const dbPath = arg('db');
let messages: number | null = null;
if (dbPath && isBun) {
  const { Database } = await import('bun:sqlite');
  const db = new Database(dbPath, { readonly: true });
  messages = (db.query('SELECT count(*) AS n FROM messages').get() as { n: number }).n;
  db.close();
  say('sqlite');
} else if (dbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  messages = (db.prepare('SELECT count(*) AS n FROM messages').get() as { n: number }).n;
  db.close();
  say('sqlite');
}

const key = process.env.DEEPSEEK_API_KEY;
let words = 0;
if (key) {
  const model = getModel('deepseek', 'deepseek-flash', { getKey: p => (p === 'deepseek' ? key : undefined) });
  say('request');
  const result = streamText({ model, prompt: 'Reply with exactly five words greeting a desktop companion.' });
  let first = true;
  for await (const delta of result.textStream) {
    if (first && delta.trim()) { say('first-token'); first = false; }
    words += delta.split(/\s+/).filter(Boolean).length;
  }
  say('done');
}

const idle = Number(arg('idle') ?? 0);
let idleCpu: number | null = null;
if (idle > 0) {
  if (isBun) Bun.gc(true); else (globalThis as { gc?: () => void }).gc?.();
  const c0 = process.cpuUsage();
  await new Promise(resolve => setTimeout(resolve, idle * 1000));
  const c1 = process.cpuUsage(c0);
  idleCpu = ((c1.user + c1.system) / 1000 / (idle * 1000)) * 100;
}
const ms = (a: string, b: string) => (mark[a] != null && mark[b] != null ? +(mark[b] - mark[a]).toFixed(1) : null);
console.log(JSON.stringify({
  name: 'spike-brain', runtime: isBun ? `bun ${Bun.version}` : `node ${process.versions.node}`,
  boot_ms: +mark.boot.toFixed(1), ready_ms: +mark.ready.toFixed(1), providers_load_ms: ms('boot', 'ready'),
  sqlite_ms: ms('ready', 'sqlite'), sqlite_messages: messages,
  request_to_first_token_ms: ms('request', 'first-token'), request_to_done_ms: ms('request', 'done'), words,
  rss_mb: Math.round(process.memoryUsage().rss / 2 ** 20), heap_mb: Math.round(process.memoryUsage().heapUsed / 2 ** 20),
  idle_s: idle, idle_cpu_pct_one_core: idleCpu == null ? null : +idleCpu.toFixed(2),
}));
process.exit(0);
