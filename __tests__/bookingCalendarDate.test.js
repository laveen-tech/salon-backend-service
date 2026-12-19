const { types } = require('pg');
const db = jest.requireActual('../config/database');

afterAll(async () => { await db.pool.end(); });

test('SQL dates remain calendar dates when serialized', () => {
  const parseDate = types.getTypeParser(1082, 'text');
  expect(JSON.stringify({ booking_date: parseDate('2026-12-19') }))
    .toBe('{"booking_date":"2026-12-19"}');
});

test('IST booking start uses the correct absolute instant across midnight', () => {
  expect(new Date('2026-12-19T00:15:00+05:30').toISOString())
    .toBe('2026-12-18T18:45:00.000Z');
});
