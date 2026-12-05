import fs from 'node:fs';
import path from 'node:path';

/** Where kite-native.exe lives: next to app.asar when packaged, in native/target when running from source. */
export function helperPath(): string | null {
  if (process.platform !== 'win32') return null;
  const candidates = [
    process.resourcesPath && path.join(process.resourcesPath, 'kite-native.exe'),
    path.join(__dirname, '..', '..', 'native', 'target', 'release', 'kite-native.exe'), // .vite/build -> repo root
    path.join(process.cwd(), 'native', 'target', 'release', 'kite-native.exe'),
  ].filter((p): p is string => !!p);
  return candidates.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) ?? null;
}
