import { describe, expect, it } from 'vitest';
import { fitFrame, visibleDisplay } from '../src/shared/viewport';

describe('helper surfaces in a smaller viewport', () => {
  it('clips the opening monitor to the available viewport and falls back when it is outside', () => {
    expect(visibleDisplay({ x: 0, y: 0, width: 760, height: 960 }, { width: 380, height: 480 })).toEqual({ x: 0, y: 0, width: 380, height: 480 });
    expect(visibleDisplay({ x: 760, y: 0, width: 760, height: 960 }, { width: 760, height: 960 })).toEqual({ x: 0, y: 0, width: 760, height: 960 });
    expect(visibleDisplay({ x: 600, y: 0, width: 760, height: 960 }, { width: 760, height: 960 })).toEqual({ x: 600, y: 0, width: 160, height: 960 });
  });
  it('keeps every edge reachable at high zoom without moving a frame that already fits', () => {
    const frame = { x: 200, y: 300, width: 540, height: 600 };
    expect(fitFrame(frame, { width: 380, height: 480 })).toEqual({ x: 8, y: 8, width: 364, height: 464 });
    expect(fitFrame(frame, { width: 1920, height: 1080 })).toEqual(frame);
  });
  it('recovers a panel on a removed display and stays within extremely small viewports', () => {
    expect(fitFrame({ x: 1500, y: 200, width: 320, height: 220 }, { width: 760, height: 960 })).toEqual({ x: 432, y: 200, width: 320, height: 220 });
    const tiny = fitFrame({ x: 10, y: 20, width: 320, height: 220 }, { width: 12, height: 10 });
    expect(tiny.x).toBeGreaterThanOrEqual(0); expect(tiny.x + tiny.width).toBeLessThanOrEqual(12);
    expect(tiny.y).toBeGreaterThanOrEqual(0); expect(tiny.y + tiny.height).toBeLessThanOrEqual(10);
  });
});
