import { filterNoise } from '../src/engine/noiseFilter.js';
import { jestGenerator } from '../src/generators/jest.js';
import { pytestGenerator } from '../src/generators/pytest.js';
import type { TestCase } from '../src/engine/storage.js';

const RECORDED = 1766486400;
const REPLAYED = 1766489999;

function masked(expected: unknown, actual: unknown, smart_masking = true) {
  const result = filterNoise(expected, actual, {}, {}, { headers: [], body_fields: [], smart_masking });
  return [result.filteredExpectedBody, result.filteredActualBody];
}

const TIMESTAMP_FIELDS = [
  'created', 'created_at', 'last_updated', 'timestamp', 'time', 'date', 'due_date', 'expires_at', 'CREATED_AT',
  'createdAt', 'expiresAt', 'lastUpdated', 'startTime', 'timestampMs',
];

test.each(TIMESTAMP_FIELDS)('masks epoch seconds and milliseconds in %s on both sides', field => {
  const both = Array(2).fill({ data: [{ [field]: '<AUTO_MASKED_EPOCH>' }] });

  expect(masked({ data: [{ [field]: RECORDED }] }, { data: [{ [field]: REPLAYED }] })).toEqual(both);
  expect(masked({ data: [{ [field]: RECORDED * 1000 + 123 }] }, { data: [{ [field]: REPLAYED * 1000 }] })).toEqual(both);
});

test.each(['id', 'price', 'total_count', 'updates', 'runtime', 'candidate', 'format', 'lifetime_value'])('keeps a large number in %s', field => {
  expect(masked({ [field]: RECORDED }, { [field]: REPLAYED })).toEqual([{ [field]: RECORDED }, { [field]: REPLAYED }]);
});

test.each([
  ['a duration', 30],
  ['zero', 0],
  ['a negative number', -RECORDED],
  ['a fraction', RECORDED + 0.5],
  ['9 digits', 999_999_999],
  ['seconds from 2100 on', 4_102_444_800],
  ['11 digits', RECORDED * 10],
  ['12 digits', 999_999_999_999],
  ['milliseconds from 2100 on', 4_102_444_800_000],
])('keeps %s in a timestamp field', (_name, value) => {
  expect(masked({ time: value }, { time: RECORDED })).toEqual([{ time: value }, { time: '<AUTO_MASKED_EPOCH>' }]);
});

test('smart_masking: false keeps an epoch', () => {
  expect(masked({ time: RECORDED }, { time: REPLAYED }, false)).toEqual([{ time: RECORDED }, { time: REPLAYED }]);
});

describe('exports', () => {
  const recorded = {
    id: 'get-item-1',
    metadata: { created_at: '2026-12-23T10:00:00.000Z', app_port: 3000, vantage_version: '1.1.0' },
    request: { method: 'GET', path: '/item', headers: {}, body: null, query: {} },
    response: { status: 200, headers: {}, body: { price: 1500000000, created_at: RECORDED } },
    curl: '',
  } as TestCase;

  test.each([
    ['jest', jestGenerator, 'expect.any(Number)'],
    ['pytest', pytestGenerator, 'ANY_NUM'],
  ])('%s accepts any number where the replay masks an epoch', (_name, generator, matcher) => {
    const code = (smart_masking: boolean) =>
      generator.generate([recorded], { noiseConfig: { headers: [], body_fields: [], smart_masking } })[0].content;

    expect(code(true)).toContain('"price": 1500000000');
    expect(code(true)).toContain(`"created_at": ${matcher}`);
    expect(code(false)).toContain(`"created_at": ${RECORDED}`);
  });
});
