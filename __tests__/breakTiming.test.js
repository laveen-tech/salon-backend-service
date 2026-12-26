const db = require('../config/database');
const { getAvailableSlots, shopTimingError, reservationError } = require('../services/slotService');
const { createBooking } = require('../controllers/customerController');
const { acceptBooking, createOfflineBooking } = require('../controllers/vendorController');

const shop = { shop_id: 1, vendor_id: 20, open_time: '09:00', close_time: '21:00',
  break_start_time: '13:15', break_end_time: '14:00', no_of_seats: 2 };
const res = () => ({status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis()});

test('availability blocks a slot partially overlapping a break', async () => {
  db.query.mockImplementation(async sql => ({rows: sql.includes('FROM vendor_shop_details') ? [shop] : []}));
  const result = await getAvailableSlots(1, '2026-12-20');
  const at = time => result.slots.find(s => s.time === time);
  expect(at('12:30').is_available).toBe(true);
  expect(at('13:00')).toMatchObject({is_available: false, is_break: true, available_seats: 0});
  expect(at('13:30').is_available).toBe(false);
  expect(at('14:00').is_available).toBe(true);
});
test.each([
  ['12:30', 45, false], ['12:30', 60, true], ['13:00', 30, true],
  ['13:15', 30, true], ['14:00', 30, false]
])('shop timing %s + %s minutes accurately handles break boundaries', (start, duration, blocked) => {
  expect(Boolean(shopTimingError(shop, start, duration))).toBe(blocked);
});

test('customer POST rejects duration overlapping break before insert', async () => {
  const client = db.__mockClient;
  db.pool.connect.mockResolvedValue(client);
  client.query.mockImplementation(async sql => {
    if (sql.includes('SELECT user_id FROM users')) return {rows:[{user_id:20}]};
    if (sql.includes('SELECT no_of_seats, shop_id')) return {rows:[shop]};
    if (sql.includes('FROM vendor_services vs')) return {rows:[{price:50, default_duration_minutes:60}]};
    if (sql.includes('SELECT COUNT(*)')) return {rows:[{count:'0'}]};
    if (sql.includes('SELECT open_time, close_time')) return {rows:[shop]};
    return {rows:[]};
  });
  const reply = res();
  await createBooking({user:{userId:7}, body:{vendor_id:20, booking_date:new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10), booking_time:'12:30', service_ids:[1]}}, reply);
  expect(reply.status).toHaveBeenCalledWith(400);
  expect(reply.json).toHaveBeenCalledWith(expect.objectContaining({message:expect.stringContaining('break time')}));
  expect(client.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO bookings'))).toBe(false);
});

test('vendor acceptance rechecks break timing for pending booking', async () => {
  db.pool.connect.mockResolvedValue(db.__mockClient);
  db.__mockClient.query.mockImplementation(async sql => {
    if (sql.includes('FROM bookings') && sql.includes('FOR UPDATE')) return { rows: [{
      booking_id:42, user_id:7, booking_date:'2026-12-20', booking_status:'pending', booking_time:'12:30', total_duration:60
    }] };
    return { rows: sql.includes('AS reservations') ? [shop] : [] };
  });
  const reply=res();
  await acceptBooking({user:{userId:20}, params:{bookingId:42}}, reply);
  expect(reply.status).toHaveBeenCalledWith(400);
  expect(db.__mockClient.query.mock.calls.some(([sql]) => sql.includes('UPDATE bookings'))).toBe(false);
});

test('offline POST rejects break overlap before insert', async () => {
  const client=db.__mockClient; db.pool.connect.mockResolvedValue(client);
  client.query.mockImplementation(async sql => {
    if (sql.includes('FROM vendor_services vs')) return {rows:[{price:50, default_duration_minutes:60}]};
    if (sql.includes('SELECT open_time, close_time')) return {rows:[shop]};
    return {rows:[]};
  });
  const reply=res();
  await createOfflineBooking({user:{userId:20}, body:{customer_name:'Walk-in', customer_phone:'test', booking_date:'2026-12-20', booking_time:'12:30', services:[{vendor_service_id:1}]}},reply);
  expect(reply.status).toHaveBeenCalledWith(400);
  expect(client.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO bookings'))).toBe(false);
});

test.each([
  ['13:00', 15, 'break'],
  ['12:30', 45, 'break'],
  ['12:30', 15, null],
  ['14:00', 15, null],
  ['15:00', 15, 'blocked'],
])('new reservations at %s for %i minutes respect the full grid', async (time, duration, expected) => {
  const client = { query: jest.fn().mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ ...shop, blocks: ['Block: 15:15 - 16:00'] }] }) };
  const error = await reservationError(client, 20, '2026-12-20', time, duration);
  if (expected) expect(error).toContain(expected);
  else expect(error).toBeNull();
});
