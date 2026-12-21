import { expect, it } from 'vitest';
import { bakeGeometry } from './geometryBatch';

it('rejects an empty geometry batch before merging', () => {
  expect(() => bakeGeometry([])).toThrowError('Incompatible geometry batch');
});
