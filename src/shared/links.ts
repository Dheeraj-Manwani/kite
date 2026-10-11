/** Only deliberate web navigation; never execute file, script or custom app schemes from model text. */
export function safeWebLink(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4096 || /\s/.test(value) || [...value].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return false;
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password; }
  catch { return false; }
}
