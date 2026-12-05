// kite-native end to end (Windows): drives the real helper through src/main/native/helper.ts.
//   cargo build --release --manifest-path native/Cargo.toml && npm run test:native-helper
// Injects only F24 (no app reacts to it) and never moves or clicks the pointer.
// Plays one quiet listening chirp to time hotkey-to-sound.
require('./register.cjs');
const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { NativeHelper } = require('../src/main/native/helper.ts');

const exe = path.join(__dirname, '..', 'native', 'target', 'release', 'kite-native.exe');
const pressF24 = () => execFileSync('powershell', ['-NoProfile', '-Command',
  "Add-Type -Name K -Namespace N -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte v, byte s, uint f, System.UIntPtr e);'; [N.K]::keybd_event(0x87,0,0,[UIntPtr]::Zero); [N.K]::keybd_event(0x87,0,2,[UIntPtr]::Zero)"]);
const waitFor = (helper, test, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { off(); reject(new Error('event timeout')); }, ms);
  const off = helper.onEvent(e => { if (test(e)) { clearTimeout(timer); off(); resolve(e); } });
});
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.round((s.length - 1) * p)]; };

(async () => {
  const logs = [];
  const helper = new NativeHelper({ executable: exe, log: (event, data) => logs.push({ event, ...data }) });
  const report = {};

  let t = performance.now();
  const ping = await helper.request({ op: 'ping' }, 5000);
  report.spawnToPingMs = +(performance.now() - t).toFixed(1);
  assert.equal(ping.awareness, 'permonitorv2');

  const { displays } = await helper.request({ op: 'displays' }, 5000);
  assert.ok(displays.length >= 1, 'at least one display');
  const rect = displays[0];
  await helper.request({ op: 'warm' }, 5000);

  // Capture: round trip as Kite sees it (request to decoded PNG bytes).
  const round = [], inside = [];
  for (let i = 0; i < 20; i++) {
    t = performance.now();
    const shot = await helper.request({ op: 'capture', rect }, 3000);
    const png = Buffer.from(shot.png, 'base64');
    round.push(performance.now() - t); inside.push(shot.totalMs);
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(png.readUInt32BE(16), rect[2]); assert.equal(png.readUInt32BE(20), rect[3]);
    await new Promise(r => setTimeout(r, 100));
  }
  report.capture = { display: rect, roundTripMedianMs: +pct(round, 0.5).toFixed(1), roundTripP95Ms: +pct(round, 0.95).toFixed(1), helperMedianMs: +pct(inside, 0.5).toFixed(1) };
  await assert.rejects(helper.request({ op: 'capture', rect: [99999, 99999, 10, 10] }, 3000), e => e.code === 'ENODISPLAY');

  // Keyboard hook: an injected F24 arrives as key down and up, flagged injected, with uiohook's code (0x76).
  await helper.setHooks(true, true);
  const down = waitFor(helper, e => e.event === 'key' && e.vk === 0x87 && e.down, 3000);
  const up = waitFor(helper, e => e.event === 'key' && e.vk === 0x87 && !e.down, 3000);
  pressF24();
  const [d, u] = await Promise.all([down, up]);
  assert.equal(d.code, 0x76); assert.equal(d.injected, true); assert.equal(u.code, 0x76);

  // Hotkey to sound: key down in the hook, then the cue's first samples in the audio buffer.
  try {
    await helper.request({ op: 'sound-warm' }, 5000);
    const heard = waitFor(helper, e => e.event === 'earcon', 3000);
    const seen = waitFor(helper, e => e.event === 'key' && e.vk === 0x87 && e.down, 3000);
    pressF24(); await seen;
    await helper.request({ op: 'earcon', kind: 'listen' }, 2000);
    report.earconKeyToBufferMs = (await heard).keyToBufferMs;
  } catch (e) { report.earcon = `skipped: ${e.code ?? e.message}`; } // no audio device

  // Crash recovery: kill the helper with hooks on; it comes back with the hooks re-armed.
  const pid = (await helper.request({ op: 'ping' }, 2000)).pid;
  process.kill(pid);
  await new Promise(r => setTimeout(r, 1200));
  const again = waitFor(helper, e => e.event === 'key' && e.vk === 0x87 && e.down, 4000);
  pressF24();
  await again;
  const pid2 = (await helper.request({ op: 'ping' }, 2000)).pid;
  assert.notEqual(pid, pid2);
  report.restartedAfterKill = true;

  await helper.setHooks(false, false);
  helper.stop();
  await new Promise(r => setTimeout(r, 800));
  assert.throws(() => process.kill(pid2, 0), 'helper exits when stdin closes');
  console.log('PASS', JSON.stringify(report));
})().catch(e => { console.error('FAIL', e); process.exit(1); });
