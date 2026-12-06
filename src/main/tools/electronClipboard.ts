import { clipboard, ClipboardItem } from 'electron';

let nativeWriteText: ((text: string) => Promise<void>) | undefined;
/**
 * Kite's own text (what it pastes) goes through kite-native on Windows, marked to stay out of clipboard history,
 * cloud sync and clipboard monitors. Set by main at startup; Electron's writeText is the fallback.
 */
export function useNativeClipboard(writeText: ((text: string) => Promise<void>) | undefined) { nativeWriteText = writeText; }

/** Read-backed ClipboardItems cannot be written back. Materialize every payload
 * before replacing the clipboard, so restoration never depends on a live read handle. */
export const electronClipboard = {
  async read() {
    const items = await clipboard.read();
    // An empty clipboard (or one holding only formats Electron can't represent, such as copied files) reads as an
    // item with no types, and `new ClipboardItem({})` throws. Skip it: nothing saved means the paste clears afterwards.
    return Promise.all(items.filter(item => item.types.length > 0).map(async item => {
      const entries = await Promise.all(item.types.map(async type => [type, await item.getType(type)] as const));
      return new ClipboardItem(Object.fromEntries(entries));
    }));
  },
  write: (items: ClipboardItem[]) => clipboard.write(items),
  readText: () => clipboard.readText(),
  async writeText(text: string) {
    if (nativeWriteText) { try { await nativeWriteText(text); return; } catch { /* the helper is unavailable: plain write */ } }
    clipboard.writeText(text);
  },
  clear: () => clipboard.clear(),
};
