const db = require('../config/database');
const { acceptBooking, completeBooking } = require('../controllers/vendorController');

const response = () => {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  return res;
};
const request = { user: { userId: 20 }, params: { bookingId: 42 }, body: {} };

test('vendor can accept an owned pending booking', async () => {
  db.pool.connect.mockResolvedValue(db.__mockClient);
  db.__mockClient.query.mockImplementation(async (sql, params) => {
    if (sql.includes('SELECT booking_id, user_id, booking_status')) {
      expect(params).toEqual([42, 20]);
      return { rows: [{ booking_id: 42, user_id: 7, booking_status: 'pending', booking_date: '2026-12-25', booking_time: '10:00', total_duration: 30, open_time: '09:00', close_time: '21:00' }] };
    }
    if (sql.includes('AS reservations')) return { rows: [{ open_time: '09:00', close_time: '21:00' }] };
    if (sql.includes('UPDATE bookings')) {
      return { rows: [{ booking_id: 42, user_id: 7, vendor_id: 20, booking_status: 'confirmed' }] };
    }
    return { rows: [] };
  });
  const res = response();
  await acceptBooking(request, res);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
    success: true, data: expect.objectContaining({ booking_status: 'confirmed' }),
  }));
});

test('completion is rejected before the absolute booking start', async () => {
  db.query.mockResolvedValueOnce({ rows: [{
    booking_id: 42, user_id: 7, booking_status: 'confirmed',
    booking_start_at: new Date(Date.now() + 60000),
  }] });
  const res = response();
  await completeBooking(request, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(db.query).toHaveBeenCalledTimes(1);
});

test('completion is allowed after the absolute booking start', async () => {
  db.query.mockImplementation(async (sql) => {
    if (sql.includes('AS booking_start_at')) return { rows: [{
      booking_id: 42, user_id: 7, booking_status: 'confirmed', total_amount: 100,
      booking_start_at: new Date(Date.now() - 60000),
    }] };
    if (sql.includes('UPDATE bookings')) return { rows: [{ booking_id: 42, booking_status: 'completed' }] };
    return { rows: [] };
  });
  const res = response();
  await completeBooking(request, res);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
});
