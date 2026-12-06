import type { BrainMethods, HostMethods } from '../shared/brain';
import { RpcError, type Handlers, type Peer } from '../shared/rpc';
import type { SecretId } from '../shared/types';
import { listModels, listVoices, testKey } from '../main/ai/discovery';
import { providerIds } from '../main/ai/catalog';

type HostPeer = Pick<Peer<BrainMethods, HostMethods>, 'call'>;

export const runtimeName = () => typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined'
  ? `bun ${(globalThis as unknown as { Bun: { version: string } }).Bun.version}`
  : process.versions.electron ? `node ${process.versions.node} (electron ${process.versions.electron})` : `node ${process.versions.node}`;

const isSecret = (value: unknown): value is SecretId => [...providerIds, 'cartesia'].includes(value as SecretId);

/** The brain's side of the contract. `host` is how it asks the shell for what only the shell has. */
export function brainHandlers(host: () => HostPeer): Handlers<BrainMethods> {
  const key = async (id: SecretId) => (await host().call('secrets.get', { id }, 5_000)).key ?? '';
  const required = async (id: SecretId) => { const k = await key(id); if (!k) throw new RpcError('ENOKEY'); return k; };
  return {
    ping: () => ({ runtime: runtimeName(), pid: process.pid, uptimeMs: Math.round(performance.now()), rssMb: Math.round(process.memoryUsage().rss / 2 ** 20) }),
    'providers.test': async ({ provider, voiceId }) => {
      if (!isSecret(provider) || (voiceId !== undefined && typeof voiceId !== 'string')) throw new RpcError('EARGS');
      return testKey(provider, await key(provider), voiceId);
    },
    'models.list': async ({ provider }) => {
      if (!providerIds.includes(provider)) throw new RpcError('EARGS');
      const k = await required(provider);
      try { return await listModels(provider, k); } catch { throw new RpcError('EPROVIDER'); }
    },
    'voices.list': async () => {
      const k = await required('cartesia');
      try { return await listVoices(k); } catch { throw new RpcError('EPROVIDER'); }
    },
  };
}
