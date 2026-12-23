import type { InputFrame } from './types';

export function mirrorInputFrame(frame: InputFrame, mirrored: boolean): InputFrame {
  return mirrored ? { ...frame, steer: frame.steer === 0 ? 0 : -frame.steer } : frame;
}
