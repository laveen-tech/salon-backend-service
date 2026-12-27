const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../server');
const db = require('../config/database');
const customer = require('../controllers/customerController');
const vendor = require('../controllers/vendorController');
const admin = require('../controllers/adminController');
const { getISTBookingStart } = require('../config/istDateTime');

const futureDate = () => new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
const reply = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const customerRequest = (date, time) => ({ user: { userId: 7 }, body: { vendor_id: 20, booking_date: date, booking_time: time, service_ids: [1] } });

beforeEach(() => db.pool.connect.mockResolvedValue(db.__mockClient));

test('IST start parsing handles midnight boundaries and invalid calendar dates', () => {
  expect(getISTBookingStart('2027-01-01', '00:00')).toBe(Date.parse('2026-12-31T18:30:00Z'));
  expect(getISTBookingStart('2027-01-01', '9:30:00')).toBe(Date.parse('2027-01-01T04:00:00Z'));
  expect(getISTBookingStart('2027-02-30', '09:00')).toBeNull();
  expect(getISTBookingStart('2027-01-01', '24:00')).toBeNull();
});

test.each([['2000-01-01', '09:00'], ['2027-02-30', '09:00'], ['2027-01-01', '25:00']])('invalid or past appointment %s %s causes no booking write', async (date, time) => {
  const res = reply();
  await customer.createBooking(customerRequest(date, time), res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(db.__mockClient.query).not.toHaveBeenCalled();
  expect(db.__mockClient.release).toHaveBeenCalled();
});

test('today in IST with an elapsed start is rejected', async () => {
  const now = Date.parse('2027-01-01T06:00:00Z'); // 11:30 IST
  jest.spyOn(Date, 'now').mockReturnValue(now);
  const res = reply();
  await customer.createBooking(customerRequest('2027-01-01', '11:00'), res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(db.__mockClient.query).not.toHaveBeenCalled();
});

test('unapproved or inactive shop cannot create a customer booking', async () => {
  const client = db.__mockClient;
  client.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ user_id: 20 }] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
  const res = reply();
  await customer.createBooking(customerRequest(futureDate(), '10:00'), res);
  expect(res.status).toHaveBeenCalledWith(404);
  expect(client.query.mock.calls[2][0]).toContain("verification_status IN ('approved', 'partially_approved')");
  expect(client.query.mock.calls[2][0]).toContain("status = 'active'");
  expect(client.query).toHaveBeenCalledWith('ROLLBACK');
});

test('disabled or inactive service cannot create a booking', async () => {
  const client = db.__mockClient;
  client.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ user_id: 20 }] }).mockResolvedValueOnce({ rows: [{ shop_id: 1 }] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
  const res = reply();
  await customer.createBooking(customerRequest(futureDate(), '10:00'), res);
  expect(res.status).toHaveBeenCalledWith(400);
  const sql = client.query.mock.calls[3][0];
  expect(sql).toContain('vs.is_available = true');
  expect(sql).toContain("sm.status = 'active'");
  expect(sql).toContain('sm.is_available = true');
  expect(client.query).toHaveBeenCalledWith('ROLLBACK');
});

const conflictCases = [
  ['customer cancel', customer.cancelBooking, {user:{userId:7},params:{bookingId:42},body:{cancellation_reason:'Changed plans'}}, {booking_id:42,vendor_id:20,booking_status:'confirmed'}],
  ['vendor reject', vendor.rejectBooking, {user:{userId:20},params:{bookingId:42},body:{rejection_reason:'Unavailable'}}, {booking_id:42,user_id:7,booking_status:'pending'}],
  ['vendor complete', vendor.completeBooking, {user:{userId:20},params:{bookingId:42},body:{}}, {booking_id:42,user_id:7,booking_status:'confirmed',booking_start_at:new Date(Date.now()-60000),total_amount:100}],
  ['vendor no show', vendor.markNoShow, {user:{userId:20},params:{bookingId:42},body:{}}, {booking_id:42,user_id:7,booking_status:'confirmed'}],
  ['admin cancel', admin.cancelBooking, {user:{userId:1},params:{id:42},body:{cancellation_reason:'Override',cancelled_by:'admin'}}, {booking_id:42,booking_status:'confirmed'}],
  ['admin complete', admin.updateBookingStatus, {user:{userId:1},params:{id:42},body:{booking_status:'completed'}}, {booking_id:42,booking_status:'confirmed'}]
];

test.each(conflictCases)('%s reports conflict and skips secondary writes when another operation won', async (_, handler, req, booking) => {
  db.query.mockResolvedValueOnce({rows:[booking]}).mockResolvedValueOnce({rows:[]});
  const res = reply();
  await handler(req,res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({success:false,message:expect.stringContaining('Booking status changed')}));
  expect(db.query).toHaveBeenCalledTimes(2);
  expect(db.query.mock.calls[1][0]).toMatch(/AND booking_status/);
});

test('vendor cannot use personal customer booking routes but shared catalogue still works', async () => {
  const token = jwt.sign({userId:20,userType:'VENDOR',deviceId:'dev-v'},process.env.JWT_SECRET);
  const auth = {Authorization:`Bearer ${token}`};
  const account = {rows:[{status:'active',user_type:'VENDOR',session_version:0,device_id:'dev-v'}]};
  db.query.mockResolvedValueOnce(account);
  await request(app).post('/api/customer/bookings').set(auth).send({}).expect(403);
  db.query.mockResolvedValueOnce(account).mockResolvedValueOnce({rows:[]});
  await request(app).get('/api/customer/categories').set(auth).expect(200);
});

test('blocked time skips a booking completed concurrently and reports zero cancellations', async () => {
  const client = db.__mockClient;
  client.query.mockResolvedValueOnce({ rows: [] }) // BEGIN
    .mockResolvedValueOnce({ rows: [] }) // day lock
    .mockResolvedValueOnce({ rows: [{ cnt: '1' }] })
    .mockResolvedValueOnce({ rows: [{ holiday_id: 5 }] })
    .mockResolvedValueOnce({ rows: [{ booking_id: 42, customer_id: 7 }] })
    .mockResolvedValueOnce({ rows: [] }) // conditional update lost race
    .mockResolvedValueOnce({ rows: [] }); // COMMIT
  db.query.mockResolvedValueOnce({ rows: [{ shop_name: 'Salon' }] });
  const res = reply();
  const date = require('../config/istDateTime').getISTDateString();
  await vendor.blockTime({ user: { userId: 20 }, body: { date, block_full_day: true } }, res);
  expect(res.status).toHaveBeenCalledWith(201);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ conflicting_bookings: 0 }) }));
  expect(client.query.mock.calls[5][0]).toContain("booking_status IN ('confirmed', 'pending')");
  expect(client.query).toHaveBeenCalledWith('COMMIT');
  expect(db.query).toHaveBeenCalledTimes(1);
});

test('available slots use the lesser of worker and chair counts', async () => {
  db.query.mockReset()
    .mockResolvedValueOnce({ rows: [{ vendor_id: 20, no_of_seats: 4, no_of_workers: 2, open_time: '10:00', close_time: '12:00' }] })
    .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ booking_time: '10:00', total_duration: 60 }, { booking_time: '10:30', total_duration: 30, is_offline: true }] });
  const result = await require('../services/slotService').getAvailableSlots(42, futureDate());
  expect(result.totalSeats).toBe(2);
  expect(result.slots.map(s => s.available_seats)).toEqual([1, 0, 2, 2]);
});

test('customer slot discovery excludes shops outside approved states', async () => {
  db.query.mockResolvedValueOnce({ rows: [] });
  const result = await require('../services/slotService').getAvailableSlots(42, futureDate());
  expect(result.error).toBe('Shop not found');
  expect(db.query.mock.calls[0][0]).toContain("vsd.verification_status IN ('approved', 'partially_approved')");
  expect(db.query).toHaveBeenCalledTimes(1);
});


describe('Same-day offline reservations', () => {
  const request = {
    user: { userId: 20 },
    body: {
      reserve: true, customer_name: 'Priya', booking_date: '2027-01-01',
      booking_time: '10:00', services: [{ vendor_service_id: 99 }]
    }
  };
  const client = db.__mockClient;
  let reservations;
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-31T23:00:00Z') });
    reservations = [];
    client.query.mockReset();
    client.query.mockImplementation(async sql => {
      if (sql.includes('SELECT shop_id')) return { rows: [{ shop_id: 7 }] };
      if (sql.includes('FROM vendor_services vs')) {
        expect(sql).toContain('COALESCE(vs.duration_minutes, sm.default_duration_minutes, 30)');
        return { rows: [{ service_id: 5, service_name: 'Haircut', price: 350, default_duration_minutes: 60 }] };
      }
      if (sql.includes('SELECT open_time, close_time')) {
        return { rows: [{ open_time: '08:00', close_time: '21:00', no_of_seats: 2, reservations }] };
      }
      if (sql.includes('INSERT INTO bookings')) return { rows: [{ booking_id: 42, booking_status: 'confirmed', payment_status: 'pending' }] };
      return { rows: [] };
    });
  });
  afterEach(() => jest.useRealTimers());

  test('reserves a seat without a phone, payment or completed revenue', async () => {
    reservations = [{ booking_time: '10:30', duration: 30 }];
    const res = reply();
    await vendor.createOfflineBooking(request, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json.mock.calls[0][0].data).toMatchObject({ is_offline: true, customer_name: 'Priya', booking_status: 'confirmed', payment_status: 'pending' });
    expect(res.json.mock.calls[0][0].data).not.toHaveProperty('customer_phone');
    const [sql, params] = client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO bookings'));
    expect(sql).toContain("'confirmed', 'cash', 'pending'");
    expect(params).toEqual([20, '2027-01-01', '10:00', 350, 'Priya']);
    expect(client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO booking_services'))[1])
      .toEqual([42, 5, 'Haircut', 350, 60, '10:00', '11:00']);
    expect(client.query.mock.calls.some(([sql]) => sql.includes('total_revenue'))).toBe(false);
  });

  test.each([
    { booking_date: '2026-12-31' }, { booking_date: '2027-01-02' },
    { booking_time: '04:30' }, { booking_time: '10:15' },
    { customer_phone: '123' }, { customer_name: ' ' }
  ])('rejects invalid input before writing %j', async patch => {
    const res = reply();
    await vendor.createOfflineBooking({ ...request, body: { ...request.body, ...patch } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(client.query).not.toHaveBeenCalled();
  });

  test('rejects a third booking during the second half of a service', async () => {
    reservations = [{ booking_time: '10:00', duration: 60 }, { booking_time: '10:30', duration: 30 }];
    const res = reply();
    await vendor.createOfflineBooking(request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(client.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO bookings'))).toBe(false);
  });

  test('cancels only the vendor’s own confirmed offline reservation', async () => {
    db.query.mockReset().mockResolvedValueOnce({ rows: [{ booking_id: 42 }] }).mockResolvedValueOnce({ rows: [] });
    const req = { user: request.user, params: { bookingId: '42' }, body: { cancellation_reason: 'Customer requested' } };
    const res = reply();
    await vendor.cancelOfflineBooking(req, res);
    expect(res.json.mock.calls[0][0].success).toBe(true);
    expect(db.query.mock.calls[0][0]).toContain("vendor_id = $2 AND user_id = $2");
    expect(db.query.mock.calls[0][0]).toContain("booking_status = 'confirmed'");
    expect(db.query.mock.calls[0][1]).toEqual([42, 20, 'Customer requested']);
    await vendor.cancelOfflineBooking(req, res);
    expect(res.status).toHaveBeenCalledWith(409);
  });

  test('completion counts revenue once and skips guest notifications', async () => {
    const row = { booking_status: 'confirmed', user_id: 20, booking_start_at: new Date(Date.now() - 60000), total_amount: 350 };
    db.query.mockReset().mockResolvedValueOnce({ rows: [row] }).mockResolvedValueOnce({ rows: [row] })
      .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ ...row, booking_status: 'completed' }] });
    const req = { user: request.user, params: { bookingId: '42' }, body: {} };
    const res = reply();
    await vendor.completeBooking(req, res);
    expect(res.json.mock.calls[0][0].success).toBe(true);
    await vendor.completeBooking(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(db.query.mock.calls.filter(([sql]) => sql.includes('total_revenue'))).toHaveLength(1);
    expect(db.query.mock.calls.some(([sql]) => sql.includes('notifications'))).toBe(false);
  });
});
