import { afterEach, expect, it, vi } from 'vitest';
import { ApprovalBroker } from '../src/main/tools/approval';

afterEach(() => vi.useRealTimers());
function currentId(broker: ApprovalBroker) {
  const card = broker.current; if (!card) throw new Error('Expected a pending approval'); return card.approvalId;
}
it('ordinary decisions wait without a countdown or deadline; closing the session denies them', async () => {
  vi.useFakeTimers(); const shown = vi.fn(), decided = vi.fn(), abort = new AbortController();
  const broker = new ApprovalBroker(shown, decided);
  const result = broker.request('write_clipboard', 'Copy?', { text: 'Fixture' }, false, abort.signal);
  expect(broker.current?.expiresAt).toBe(0);
  await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
  expect(broker.current?.state).toBe('waiting'); expect(decided).not.toHaveBeenCalled();
  abort.abort(); expect(await result).toBe('denied'); expect(broker.current).toBeUndefined();
});
it('postponing invalidates the old card; review refreshes the destination and needs a separate decision', async () => {
  const abort = new AbortController(), refresh = vi.fn(async () => 'Paste into window B?'), decided = vi.fn();
  const broker = new ApprovalBroker(vi.fn(), decided);
  const result = broker.request('type_text', 'Paste into window A?', { text: 'Fixture' }, false, abort.signal, refresh);
  const original = currentId(broker);
  expect(broker.later(original)).toBe(true); const postponed = currentId(broker);
  expect(broker.decide(original, true)).toBe(false); expect(broker.decide(postponed, true)).toBe(false);
  expect(await broker.review(postponed)).toBe(true);
  expect(refresh).toHaveBeenCalledOnce(); expect(broker.current?.summary).toBe('Paste into window B?'); expect(decided).not.toHaveBeenCalled();
  expect(broker.decide(postponed, true)).toBe(false);
  expect(broker.decide(currentId(broker), true, 'once')).toBe(true);
  expect(await result).toBe('approved'); expect(broker.takeScope(original)).toBe('once'); expect(broker.takeScope(original)).toBeUndefined();
});
it('a failed refresh blocks approval and can be cancelled with the original session identity', async () => {
  const broker = new ApprovalBroker(vi.fn(), vi.fn());
  const result = broker.request('type_text', 'Paste?', {}, false, new AbortController().signal, async () => { throw new Error('Window gone'); });
  const original = currentId(broker); broker.later(original);
  expect(await broker.review(currentId(broker))).toBe(false);
  expect(broker.current?.reviewError).toContain('Nothing ran'); expect(broker.decide(currentId(broker), true)).toBe(false);
  broker.cancel(original); expect(await result).toBe('denied'); expect(broker.current).toBeUndefined();
});
it('cancellation while review is in flight cannot resurrect a card or grant permission', async () => {
  let finish!: (value: string) => void;
  const broker = new ApprovalBroker(vi.fn(), vi.fn()); const abort = new AbortController();
  const result = broker.request('type_text', 'Paste?', {}, false, abort.signal, () => new Promise(resolve => { finish = resolve; }));
  broker.later(currentId(broker)); const reviewing = broker.review(currentId(broker));
  const id = currentId(broker); expect(broker.decide(id, true)).toBe(false);
  abort.abort(); finish('Changed'); expect(await reviewing).toBe(false); expect(await result).toBe('denied'); expect(broker.current).toBeUndefined();
});
