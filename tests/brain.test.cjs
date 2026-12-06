const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { Peer, RpcError } = require('../src/shared/rpc.ts');

/** Two peers joined in memory; messages are cloned and delivered on a later tick, like a real port. */
function pair(aHandlers, bHandlers) {
  const ends = [];
  const channel = index => ({
    send: message => { const copy = structuredClone(message); setImmediate(() => ends[1 - index]?.forEach(listener => listener(copy))); },
    listen: listener => { (ends[index] ??= []).push(listener); },
  });
  return [new Peer(channel(0), aHandlers), new Peer(channel(1), bHandlers)];
}

test('the brain pipe carries calls both ways, events, error codes, timeouts and close', async () => {
  const errors = [];
  const [host, brain] = pair(
    { 'secrets.get': ({ id }) => ({ key: id === 'groq' ? 'k' : null }) },
    {
      ping: async () => ({ runtime: 'test', pid: 1, uptimeMs: 0, rssMb: 0 }),
      'models.list': async ({ provider }) => { const { key } = await brain.call('secrets.get', { id: provider }); if (!key) throw new RpcError('ENOKEY'); return [{ provider, id: 'm' }]; },
      'voices.list': () => { throw new Error('secret detail sk-123'); },
      'providers.test': () => new Promise(() => {}),
    },
  );
  brain.options.onError = (method, error) => errors.push([method, error.message]);
  const events = []; host.on('ready', data => events.push(data));
  brain.emit('ready', { bootMs: 12, runtime: 'test' });

  assert.equal((await host.call('ping', {})).runtime, 'test');
  assert.deepEqual(await host.call('models.list', { provider: 'groq' }), [{ provider: 'groq', id: 'm' }]);
  await assert.rejects(host.call('models.list', { provider: 'openai' }), e => e instanceof RpcError && e.code === 'ENOKEY');
  // An unexpected error crosses only as EINTERNAL; its message (which could hold anything) stays on the brain's side.
  await assert.rejects(host.call('voices.list', {}), e => e.code === 'EINTERNAL' && !e.message.includes('sk-123'));
  assert.deepEqual(errors, [['voices.list', 'secret detail sk-123']]);
  await assert.rejects(host.call('nope', {}), e => e.code === 'EMETHOD');
  await assert.rejects(host.call('toString', {}), e => e.code === 'EMETHOD');
  await assert.rejects(host.call('providers.test', { provider: 'groq' }, 30), e => e.code === 'ETIMEOUT');
  assert.deepEqual(events, [{ bootMs: 12, runtime: 'test' }]);

  const waiting = host.call('providers.test', { provider: 'groq' });
  host.close('EDOWN');
  await assert.rejects(waiting, e => e.code === 'EDOWN');
  await assert.rejects(host.call('ping', {}), e => e.code === 'EDOWN');
});

test('the brain runs on plain Node over stdio: ready, ping, asks the host for keys, refuses bad params, exits with its host', async () => {
  const child = spawn(process.execPath, ['--require', path.join(__dirname, 'register.cjs'), path.join(__dirname, '..', 'src', 'brain', 'brain.ts')], { stdio: ['pipe', 'pipe', 'pipe'] });
  const asked = [];
  let ready;
  const readyEvent = new Promise(resolve => { ready = resolve; });
  const host = new Peer({
    send: message => child.stdin.write(JSON.stringify(message) + '\n'),
    listen: listener => createInterface({ input: child.stdout }).on('line', line => listener(JSON.parse(line))),
  }, { 'secrets.get': ({ id }) => { asked.push(id); return { key: null }; } });
  host.on('ready', ready);
  const exited = new Promise(resolve => child.on('exit', resolve));
  try {
    let timer;
    const info = await Promise.race([readyEvent, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('brain did not start')), 20_000); })]).finally(() => clearTimeout(timer));
    assert.match(info.runtime, /^node /);
    assert.ok(info.bootMs >= 0);
    const ping = await host.call('ping', {});
    assert.equal(ping.pid, child.pid);
    // No key saved: the brain asks the host, gets none, and answers without touching the network.
    assert.deepEqual(await host.call('providers.test', { provider: 'groq' }), { status: 'invalid key' });
    await assert.rejects(host.call('models.list', { provider: 'groq' }), e => e.code === 'ENOKEY');
    await assert.rejects(host.call('voices.list', {}), e => e.code === 'ENOKEY');
    assert.deepEqual(asked, ['groq', 'groq', 'cartesia']);
    await assert.rejects(host.call('models.list', { provider: 'cartesia' }), e => e.code === 'EARGS');
    await assert.rejects(host.call('providers.test', { provider: '__proto__' }), e => e.code === 'EARGS');
  } finally {
    child.stdin.end();
    let timer;
    const code = await Promise.race([exited, new Promise(resolve => { timer = setTimeout(() => { child.kill(); resolve('killed'); }, 5_000); })]);
    clearTimeout(timer);
    assert.equal(code, 0);
  }
});
