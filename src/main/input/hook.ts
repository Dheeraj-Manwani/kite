import { globalInput, InputKey as UiohookKey } from './globalInput';
import { initialPtt, stepPtt, PttAction } from './pttMachine';
import { settingsConfig } from '../settings/config';

export function startPttHook(onAction: (action: PttAction | 'escape') => void, combo: readonly string[] = settingsConfig.pushToTalk) {
  let state = initialPtt();
  const physical = new Map<number, string>();
  const logical = (code: number) => {
    if (code === UiohookKey.Ctrl || code === UiohookKey.CtrlRight) return 'Control';
    if (code === UiohookKey.Meta || code === UiohookKey.MetaRight) return 'Meta';
    if (code === UiohookKey.Alt || code === UiohookKey.AltRight) return 'Alt';
    if (code === UiohookKey.Shift || code === UiohookKey.ShiftRight) return 'Shift';
    return String(code);
  };
  const handle = (code: number, down: boolean) => {
    const key = logical(code);
    if (down) {
      if (physical.has(code)) return;
      const alreadyDown = [...physical.values()].includes(key);
      physical.set(code, key);
      if (alreadyDown) return;
    } else {
      if (!physical.delete(code) || [...physical.values()].includes(key)) return;
    }
    const result = stepPtt(state, { key, down, now: performance.now() }, combo, settingsConfig.minHoldMs);
    state = result.state;
    if (down && code === UiohookKey.Escape) onAction('escape');
    else if (result.action) onAction(result.action);
  };
  const keydown = ({ keycode }: { keycode: number }) => handle(keycode, true);
  const keyup = ({ keycode }: { keycode: number }) => handle(keycode, false);
  globalInput.on('keydown', keydown); globalInput.on('keyup', keyup);
  try { globalInput.start(); } catch (error) {
    globalInput.removeListener('keydown', keydown); globalInput.removeListener('keyup', keyup); throw error;
  }
  return () => {
    globalInput.removeListener('keydown', keydown); globalInput.removeListener('keyup', keyup);
    globalInput.stop(); physical.clear(); state = initialPtt();
  };
}
