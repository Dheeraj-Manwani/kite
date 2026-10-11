import { afterEach, describe, expect, it } from 'vitest';
import { reactionMotion } from '../src/renderer/voice/frame';
import { voiceRuntime } from '../src/renderer/voice/runtime';

afterEach(() => { voiceRuntime.reaction = null; voiceRuntime.alarmUntil = 0; voiceRuntime.toolPose = null; });
describe('quiet motion returns to idle', () => {
  it('expires a suppressed reaction so Subtle and reduced motion can stop redrawing', () => {
    voiceRuntime.reaction = { kind: 'perk', at: 1000 };
    expect(reactionMotion(2300, true)).toEqual({ x: 0, y: 0, tilt: 0, stretch: 1, tailY: 0, flutter: 0 });
    expect(voiceRuntime.reaction).toBeNull();
  });
  it('keeps a fresh reaction available when motion is enabled again, then clears it', () => {
    voiceRuntime.reaction = { kind: 'perk', at: 1000 };
    reactionMotion(1100, true);
    expect(voiceRuntime.reaction?.kind).toBe('perk');
    expect(reactionMotion(1150, false)).not.toEqual({ x: 0, y: 0, tilt: 0, stretch: 1, tailY: 0, flutter: 0 });
    reactionMotion(2400, false);
    expect(voiceRuntime.reaction).toBeNull();
  });
});
