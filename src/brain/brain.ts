/**
 * Kite's brain: the TypeScript that thinks (models, voice turns, tools, memory, storage), in its own Node process.
 * Electron starts it as a utility process and talks over its message port; anything else (tests, the Rust shell)
 * starts it with plain Node and talks newline-delimited JSON over stdin/stdout. It exits when its host goes away.
 */
import { createInterface } from 'node:readline';
import type { BrainEvents, BrainMethods, HostMethods } from '../shared/brain';
import { Peer, type Channel, type Wire } from '../shared/rpc';
import { brainHandlers, runtimeName } from './handlers';

interface Port { postMessage(message: unknown): void; on(event: 'message', listener: (event: { data: unknown }) => void): void }

function portChannel(port: Port): Channel {
  return { send: message => port.postMessage(message), listen: listener => port.on('message', event => listener(event.data as Wire)) };
}

function stdioChannel(): Channel {
  return {
    send: message => { process.stdout.write(JSON.stringify(message) + '\n'); },
    listen: listener => {
      const lines = createInterface({ input: process.stdin });
      lines.on('line', line => { let message: Wire; try { message = JSON.parse(line); } catch { return; } listener(message); });
      lines.on('close', () => process.exit(0));
    },
  };
}

const port = (process as unknown as { parentPort?: Port }).parentPort;
const channel = port ? portChannel(port) : stdioChannel();
const peer: Peer<BrainMethods, HostMethods, BrainEvents> = new Peer<BrainMethods, HostMethods, BrainEvents>(channel, brainHandlers((): Peer<BrainMethods, HostMethods, BrainEvents> => peer), {
  // Details stay here (stderr): the host only learns the method failed.
  onError: (method, error) => { process.stderr.write(`[brain] ${method} failed: ${error instanceof Error ? error.name : typeof error}\n`); },
});
peer.emit('ready', { bootMs: Math.round(performance.now()), runtime: runtimeName() });
