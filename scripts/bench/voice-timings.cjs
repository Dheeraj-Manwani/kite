// Kite revamp benchmark: voice and capture timings from kite.db (read-only).
//   node scripts/bench/voice-timings.cjs [--name electron-kite] [--since 2026-11-01] [--db <path>]
// Appends one JSON row to docs/performance/revamp/bench.jsonl.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const dbPath = arg('db', path.join(process.env.APPDATA, 'Kite', 'kite.db'));
const since = arg('since', '1970-01-01');
const name = arg('name', 'electron-kite');
const out = path.join(__dirname, '..', '..', 'docs', 'performance', 'revamp', 'bench.jsonl');

const db = new DatabaseSync(dbPath, { readOnly: true });
const cols = db.prepare('PRAGMA table_info(messages)').all().map(r => r.name);
const metrics = ['transcribe_ms', 'first_token_ms', 'tts_first_audio_ms', 'voice_to_voice_ms', 'capture_ms'].filter(c => cols.includes(c));
const timeCol = ['created_at', 'createdAt', 'ts', 'at'].find(c => cols.includes(c));

const pct = (xs, p) => xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * (xs.length - 1) + 0.5))] : null;
const row = { at: new Date().toISOString().slice(0, 19), name: `${name}-voice`, source: 'kite.db', since };
for (const m of metrics) {
  const where = timeCol ? `AND ${timeCol} >= ?` : '';
  const sql = `SELECT ${m} AS v FROM messages WHERE ${m} IS NOT NULL AND ${m} > 0 ${where} ORDER BY v`;
  const xs = (timeCol ? db.prepare(sql).all(Date.parse(since)) : db.prepare(sql).all()).map(r => r.v); // created_at is epoch ms
  row[m] = { n: xs.length, median: pct(xs, 0.5), p95: pct(xs, 0.95) };
}
db.close();
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.appendFileSync(out, JSON.stringify(row) + '\n');
console.log(JSON.stringify(row, null, 2));
