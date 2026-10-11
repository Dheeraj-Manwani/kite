import { describe, expect, it } from 'vitest';
import { safeWebLink } from '../src/shared/links';

describe('deliberate answer links', () => {
  it('accepts normal web pages and encoded query values', () => {
    for (const url of ['https://example.com/help', 'http://example.com/', 'https://example.com/search?q=hello%20world#result']) expect(safeWebLink(url)).toBe(true);
  });
  it('rejects app execution, embedded credentials and misleading whitespace', () => {
    for (const url of [null, 3, 'javascript:alert(1)', 'file:///C:/Windows/System32/cmd.exe', 'data:text/html,test', 'mailto:test@example.com', 'https://user:password@example.com', 'https://example.com\n', ' https://example.com', 'https://example.com/\u0000', 'https://example.com/\u007f', 'https://' ]) expect(safeWebLink(url)).toBe(false);
  });
});
