// Runs the compiled brain the way the Rust host would: spawn, wait for "ready", time each event
// from the parent's side (so process creation and runtime start-up are included).
//   node spikes/brain/run.cjs [--runs 5] [--idle 30] [--node]
// --node runs dist/kite-brain-node.mjs (bun build --target=node) on this Node instead of the compiled Bun executable.
// Reads DEEPSEEK_API_KEY from the repo .env and passes only that variable to the child (never printed).
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const runs = Number(arg('runs', 5));
const idle = Number(arg('idle', 30));
const onNode = process.argv.includes('--node');
const exe = onNode ? process.execPath : path.join(__dirname, 'dist', 'kite-brain.exe');
const lead = onNode ? ['--expose-gc', path.join(__dirname, 'dist', 'kite-brain-node.mjs')] : [];
const env = { ...process.env };
const line = fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/).find(l => l.startsWith('DEEPSEEK_API_KEY='));
if (line) env.DEEPSEEK_API_KEY = line.slice('DEEPSEEK_API_KEY='.length).trim();
const smol = process.argv.includes('--smol');
if (smol) env.BUN_OPTIONS = '--smol'; // smaller JavaScriptCore heap, more frequent GC
const db = path.join(process.env.APPDATA, 'Kite', 'kite.db');

function once(withIdle) {
  return new Promise((resolve, reject) => {
    const t0 = process.hrtime.bigint();
    const at = {};
    const child = spawn(exe, [...lead, '--db', db, '--idle', String(withIdle ? idle : 0)], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    let buf = '', report = null;
    child.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (l.startsWith('event ')) at[l.split(' ')[1]] = Number(process.hrtime.bigint() - t0) / 1e6;
        if (withIdle && l.startsWith('event done')) setTimeout(() => { // memory as Windows counts it, 15 s into the idle window
          const ps = `$p = Get-Process -Id ${child.pid}; '' + [math]::Round($p.WorkingSet64/1MB) + ' ' + [math]::Round($p.PrivateMemorySize64/1MB)`;
          const [ws, priv] = require('node:child_process').execFileSync('powershell', ['-NoProfile', '-Command', ps]).toString().trim().split(' ').map(Number);
          at.ws_mb = ws; at.private_mb = priv;
        }, 15000);
        else if (l.startsWith('{')) report = JSON.parse(l);
      }
    });
    child.on('exit', code => code === 0 && report ? resolve({ ...report, spawn_to_ready_ms: +at.ready.toFixed(1), spawn_to_first_token_ms: at['first-token'] ? +at['first-token'].toFixed(1) : null, ws_mb: at.ws_mb, private_mb: at.private_mb }) : reject(new Error(`brain exited ${code}`)));
  });
}

(async () => {
  const rows = [];
  for (let r = 0; r < runs; r++) rows.push(await once(r === runs - 1));
  const med = k => { const xs = rows.map(x => x[k]).filter(x => x != null).sort((a, b) => a - b); return xs.length ? xs[Math.floor((xs.length - 1) / 2)] : null; };
  const last = rows[rows.length - 1];
  const out = {
    at: new Date().toISOString().slice(0, 19), name: onNode ? 'spike-brain-node' : smol ? 'spike-brain-smol' : 'spike-brain', runtime: last.runtime, runs,
    exe_mb: +(fs.statSync(onNode ? path.join(__dirname, 'dist', 'kite-brain-node.mjs') : exe).size / 2 ** 20).toFixed(1),
    spawn_to_ready_ms_median: med('spawn_to_ready_ms'), spawn_to_ready_ms_all: rows.map(x => x.spawn_to_ready_ms),
    providers_load_ms_median: med('providers_load_ms'), sqlite_ms_median: med('sqlite_ms'), sqlite_messages: last.sqlite_messages,
    request_to_first_token_ms_median: med('request_to_first_token_ms'),
    idle_s: idle, idle_working_set_mb: last.ws_mb, idle_private_mb: last.private_mb, idle_rss_mb: last.rss_mb, idle_heap_mb: last.heap_mb, idle_cpu_pct_one_core: last.idle_cpu_pct_one_core,
  };
  fs.appendFileSync(path.join(root, 'docs', 'performance', 'revamp', 'bench.jsonl'), JSON.stringify(out) + '\n');
  console.log(JSON.stringify(out, null, 2));
})().catch(e => { console.error(e.message); process.exit(1); });
