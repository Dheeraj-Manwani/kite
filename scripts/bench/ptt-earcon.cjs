// Kite revamp benchmark: push-to-talk press to listening sound, through Kite's own code path.
//   npx electron scripts/bench/ptt-earcon.cjs [--presses 20] [--name electron-kite]
// kite-native's keyboard hook → globalInput → startPttHook (the real push-to-talk state machine) → the earcon request
// voice/service.ts sends → kite-native's sound worker. kite-native reports the time from the hook seeing the key to the
// cue's first samples in the audio buffer. Push-to-talk is bound to F24 here and F24 is the only key injected, so no
// app reacts and the user's own shortcut never fires. Appends one row to docs/performance/revamp/bench.jsonl.
const { app } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');
require('../../tests/register.cjs');
const { startPttHook } = require('../../src/main/input/hook.ts');
const { nativeHelper } = require('../../src/main/native/helper.ts');

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const presses = Number(arg('presses', 20)), name = arg('name', 'electron-kite');
const F24 = '118'; // uiohook's code for F24 (scan 0x76), as startPttHook names non-modifier keys
const delay = ms => new Promise(r => setTimeout(r, ms));
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; };

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  let stopHook, keys;
  const timeout = setTimeout(() => { console.error('FAIL timed out'); keys?.kill(); app.exit(1); }, 30000 + presses * 1500);
  try {
    const helper = nativeHelper();
    if (!helper.available) throw Error('kite-native.exe not found: run npm run native:build');
    const earcons = [], starts = [];
    helper.onEvent(e => { if (e.event === 'earcon' && e.kind === 'listen') earcons.push(Number(e.keyToBufferMs)); });
    await helper.request({ op: 'sound-warm' }, 3000);
    stopHook = startPttHook(action => {
      if (action !== 'start') return;
      starts.push(performance.now());
      void helper.request({ op: 'earcon', kind: 'listen' }, 2000).catch(() => undefined);
    }, [F24]);
    await delay(500); // hooks armed
    // One long-lived process presses F24 per line on stdin (keybd_event, keyboard only).
    keys = spawn('powershell', ['-NoProfile', '-Command', "Add-Type -Name K -Namespace N -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte v, byte s, uint f, System.UIntPtr e);'; while (($l = [Console]::In.ReadLine()) -ne $null) { [N.K]::keybd_event(0x87,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 300; [N.K]::keybd_event(0x87,0,2,[UIntPtr]::Zero) }"], { stdio: ['pipe', 'ignore', 'inherit'] });
    for (let i = 0; i < presses; i++) {
      const before = earcons.length;
      keys.stdin.write('press\n');
      for (let w = 0; w < 100 && earcons.length === before; w++) await delay(20);
      if (earcons.length === before) throw Error(`no listening sound for press ${i + 1}`);
      await delay(500);
    }
    const row = { at: new Date().toISOString().slice(0, 19), name: `${name}-ptt-earcon`, presses: earcons.length,
      key_to_buffer_ms_median: +pct(earcons, 0.5).toFixed(1), key_to_buffer_ms_p95: +pct(earcons, 0.95).toFixed(1), key_to_buffer_ms_max: +Math.max(...earcons).toFixed(1),
      path: 'kite-native hook -> globalInput -> startPttHook -> earcon request -> audio buffer' };
    fs.appendFileSync(path.join(__dirname, '..', '..', 'docs', 'performance', 'revamp', 'bench.jsonl'), JSON.stringify(row) + '\n');
    console.log('PASS ' + JSON.stringify(row));
  } catch (error) { console.error('FAIL', error); process.exitCode = 1; }
  finally { clearTimeout(timeout); stopHook?.(); keys?.stdin.end(); nativeHelper().stop(); setTimeout(() => app.exit(process.exitCode || 0), 300); }
});
