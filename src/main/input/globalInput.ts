import { EventEmitter } from 'node:events';
import { uIOhook } from 'uiohook-napi';
import { nativeHelper, type NativeEvent } from '../native/helper';

/** Key codes as uiohook numbers them (scan code, plus 0xE00 for extended keys); kite-native sends the same. */
export const InputKey = { Escape: 0x01, Ctrl: 0x1d, CtrlRight: 0xe1d, Shift: 0x2a, ShiftRight: 0x36, Alt: 0x38, AltRight: 0xe38, Meta: 0xe5b, MetaRight: 0xe5c } as const;
export interface InputKeyEvent { keycode: number; injected?: boolean; /** kite-native's clock (ms) when the hook saw it */ t?: number }
/** Physical screen coordinates. */
export interface InputMouseEvent { x: number; y: number; button: number; injected?: boolean }
type Events = { keydown: [InputKeyEvent]; keyup: [InputKeyEvent]; mousedown: [InputMouseEvent] };

/**
 * Global keyboard and mouse events for push-to-talk, guide and task take-over. On Windows they come
 * from kite-native's low-level hooks; elsewhere, or if the helper cannot hook, from uiohook-napi.
 * `start` and `stop` keep uiohook's semantics: one switch for every listener.
 */
class GlobalInput extends EventEmitter<Events> {
  private source: 'native' | 'uiohook' | null = null;
  private offNative?: () => void;
  constructor(private log: (event: string, data?: Record<string, unknown>) => void = () => undefined) { super(); }
  configure(log: (event: string, data?: Record<string, unknown>) => void) { this.log = log; }
  get backend() { return this.source; }
  private forwardNative = (e: NativeEvent) => {
    if (e.event === 'key') this.emit(e.down ? 'keydown' : 'keyup', { keycode: Number(e.code), injected: !!e.injected, t: Number(e.t) });
    else if (e.event === 'mouse') this.emit('mousedown', { x: Number(e.x), y: Number(e.y), button: Number(e.button), injected: !!e.injected });
  };
  private forwardKeyDown = (e: { keycode: number }) => this.emit('keydown', { keycode: e.keycode });
  private forwardKeyUp = (e: { keycode: number }) => this.emit('keyup', { keycode: e.keycode });
  private forwardMouse = (e: { x: number; y: number; button: unknown }) => this.emit('mousedown', { x: e.x, y: e.y, button: Number(e.button) });
  private startUiohook() {
    uIOhook.on('keydown', this.forwardKeyDown); uIOhook.on('keyup', this.forwardKeyUp); uIOhook.on('mousedown', this.forwardMouse);
    try { uIOhook.start(); } catch (error) { this.stopUiohook(); throw error; }
    this.source = 'uiohook';
  }
  private stopUiohook() {
    uIOhook.removeListener('keydown', this.forwardKeyDown); uIOhook.removeListener('keyup', this.forwardKeyUp); uIOhook.removeListener('mousedown', this.forwardMouse);
    try { uIOhook.stop(); } catch { /* already stopped */ }
  }
  /** Throws only when no backend can start (uiohook's failure), like uIOhook.start(). */
  start() {
    if (this.source) return;
    const helper = nativeHelper();
    if (!helper.available) { this.startUiohook(); return; }
    this.source = 'native';
    this.offNative = helper.onEvent(this.forwardNative);
    helper.setHooks(true, true).then(() => this.log('input:native', { ok: true }), () => {
      // The helper could not hook (or start): fall back so push-to-talk still works.
      if (this.source !== 'native') return;
      this.offNative?.(); this.offNative = undefined; this.source = null;
      try { this.startUiohook(); this.log('input:uiohook', { ok: true, code: 'EFALLBACK' }); }
      catch { this.log('input:uiohook', { ok: false }); }
    });
  }
  stop() {
    if (this.source === 'native') { this.offNative?.(); this.offNative = undefined; void nativeHelper().setHooks(false, false).catch((): void => undefined); }
    else if (this.source === 'uiohook') this.stopUiohook();
    this.source = null;
  }
}

export const globalInput = new GlobalInput();
