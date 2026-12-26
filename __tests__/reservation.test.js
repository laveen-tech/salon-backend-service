const request = require('supertest');
const app = require('../server');
const db = require('../config/database');
const { reservationError } = require('../services/slotService');
const { createBooking } = require('../controllers/customerController');

const shop = { open_time: '09:00', close_time: '18:00', no_of_seats: 1 };
const first = { booking_time: '10:00', duration: 60 };
const second = { booking_time: '11:00', duration: 30 };

test.each([
  [{ reservations: [first] }, '10:30', 60, 'not available'],
  [{ reservations: [first] }, '11:00', 30, null],
  [{ reservations: [first, second], no_of_seats: 2 }, '10:30', 60, null],
  [{ reservations: [first, first], no_of_seats: 4, no_of_workers: 2 }, '10:00', 30, 'not available'],
  [{ reservations: [first], no_of_seats: 4, no_of_workers: 2 }, '10:00', 30, null],
  [{ reservations: [first], no_of_seats: 1, no_of_workers: 3 }, '10:00', 30, 'not available'],
  [{ reservations: [first, first], no_of_seats: 2 }, '09:30', 60, 'not available'],
  [{ holiday: true }, '10:00', 30, 'closed'],
  [{ weekly_off: true }, '10:00', 30, 'closed'],
  [{ blocks: ['Block: 10:15 - 11:30'] }, '10:00', 30, 'blocked'],
  [{}, '17:30', 60, 'closing time'],
])('reservation %j at %s for %i minutes', async (extra, start, duration, expected) => {
  const query = jest.fn().mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ ...shop, ...extra }] });
  const error = await reservationError({ query }, 20, '2027-01-05', start, duration, 7);
  expect(query.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
  expect(query.mock.calls[1][1]).toEqual([20, '2027-01-05', 7]);
  if (expected) expect(error).toContain(expected);
  else expect(error).toBeNull();
});

test('readiness reports database failures without exposing details', async () => {
  db.query.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(new Error('private detail'));
  await request(app).get('/ready').expect(200);
  const result = await request(app).get('/ready').expect(503);
  expect(result.text).not.toContain('private detail');
  expect(result.body.request_id).toBeTruthy();
  await request(app).get('/health').expect(200);
});

test('legacy request ID does not require a booking requests table', async () => {
  const client = db.__mockClient;
  db.pool.connect.mockResolvedValue(client);
  client.query.mockImplementation(async () => ({ rows: [] }));
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await createBooking({ user: { userId: 7 }, body: { vendor_id: 20, service_ids: [1],
    booking_date: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10), booking_time: '10:00', request_id: 'test-request-12345' } }, res);
  expect(res.status).toHaveBeenCalledWith(404);
  expect(client.query.mock.calls.some(([sql]) => sql.includes('booking_requests'))).toBe(false);
  expect(client.release).toHaveBeenCalled();
});
