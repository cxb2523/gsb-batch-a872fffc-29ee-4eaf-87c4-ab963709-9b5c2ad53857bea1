import { expect, it } from 'vitest';
import { rest, strokeDataSchema } from '../index.js';
import { id } from './fixtures.js';

it.each([
  ['pen', 1],
  ['text', 1],
  ['arrow', 2],
  ['ellipse', 2],
] as const)('221: %s needs at least %i point(s) on creation', (tool, minimum) => {
  for (const points of [[], [0.1], [0.1, 0.2], [0.1, 0.2, 0.3], [0.1, 0.2, 0.3, 0.4]]) {
    const data_json = { tool, width: 1, color: 'red', points, ...(tool === 'text' && { text: '字' }) };
    const valid = points.length % 2 === 0 && points.length >= minimum * 2;
    expect(strokeDataSchema.safeParse(data_json).success).toBe(valid);
    expect(
      rest.createItem.request.safeParse({ params: { id }, body: { kind: 'stroke', parent_id: id, data_json } }).success,
    ).toBe(valid);
  }
});
