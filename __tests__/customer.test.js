/**
 * Customer API Tests
 * Routes tested (all under /api/customer — require verifyToken):
 *   GET  /dashboard/stats
 *   GET  /shops
 *   GET  /shops/:shopId
 *   GET  /shops/:shopId/available-slots
 *   POST /bookings
 *   GET  /bookings
 *   GET  /bookings/:bookingId
 *   PUT  /bookings/:bookingId/cancel
 *   POST /reviews
 *   GET  /categories
 *   GET  /categories/:category/services
 *   GET  /notifications
 *   PUT  /notifications/:notificationId/read
 *   PUT  /notifications/read-all
 *   PUT  /fcm-token
 */

const request = require('supertest');
const jwt     = require('jsonwebtoken');
const app     = require('../server');
const db      = require('../config/database');

const JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-for-unit-tests';

// ─── Helpers ─────────────────────────────────────────────────────────────────

const makeCustomerToken = (userId = 10) =>
  jwt.sign({ userId, userType: 'CUSTOMER', deviceId: 'dev-c' }, JWT_SECRET, { expiresIn: '1d' });

const authHeader = (token) => ({ Authorization: `Bearer ${token}` });

/**
 * verifyToken queries the DB once to check device_id.
 * Call this before every "real" DB mock to pre-fill that first slot.
 */
const dc = (deviceId = 'dev-c') =>
  db.query.mockResolvedValueOnce({ rows: [{ device_id: deviceId, status: 'active', user_type: 'CUSTOMER', session_version: 0 }] });

/** Returns a booking date ~6 months in the future */
const futureDate = () => {
  const d = new Date();
  d.setMonth(d.getMonth() + 6);
  return d.toISOString().split('T')[0]; // YYYY-MM-DD
};

// ─── Shared fixtures ──────────────────────────────────────────────────────────

const mockShop = {
  shop_id:             1,
  vendor_id:           5,
  user_id:             5,
  shop_name:           'Test Salon',
  shop_address:        '123 Main St',
  city:                'Mumbai',
  state:               'MH',
  open_time:           '09:00',
  close_time:          '21:00',
  break_start_time:    null,
  break_end_time:      null,
  weekly_holiday:      null,   // null — NOT [] (array.toLowerCase() throws in slotService)
  no_of_seats:         2,
  latitude:            19.076,
  longitude:           72.877,
  verification_status: 'approved',
  average_rating:      4.5,
  total_reviews:       20,
};

const mockBooking = {
  booking_id:     100,
  customer_id:    10,
  vendor_id:      5,
  shop_id:        1,
  booking_date:   '2026-12-25',
  time_slot:      '10:00',
  booking_status: 'confirmed',
  status:         'active',
  total_amount:   500,
  services:       [{ service_id: 1, service_name: 'Haircut', price: 250, duration_minutes: 30 }],
};

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/customer/dashboard/stats
// ──────────────────────────────────────────────────────────────────────────────

describe('GET /api/customer/dashboard/stats', () => {
  test('should return dashboard stats for authenticated customer', async () => {
    // Arrange — controller makes 3 db.query calls:
    //   1. bookingsStats (aggregate counts)
    //   2. upcomingBookings (list)
    //   3. favoriteVendors (list)
    const token = makeCustomerToken(10);
    dc();
    db.query
      .mockResolvedValueOnce({ rows: [{ total_bookings: '5', completed_bookings: '3', upcoming_bookings: '1', cancelled_bookings: '1' }] })
      .mockResolvedValueOnce({ rows: [] })   // upcomingBookings
      .mockResolvedValueOnce({ rows: [] });  // favoriteVendors

    // Act
    const res = await request(app)
      .get('/api/customer/dashboard/stats')
      .set(authHeader(token));

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toBeDefined();
    expect(res.body.data).toHaveProperty('total_bookings');
  });

  test('should return 401 without token', async () => {
    const res = await request(app).get('/api/customer/dashboard/stats');
    expect(res.statusCode).toBe(401);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/customer/shops
// ──────────────────────────────────────────────────────────────────────────────

describe('GET /api/customer/shops', () => {
  test.each([{}, { city: 'Pune', search: 'Salon', category: 'Hair', sort_by: 'reviews' }])('returns all 30 fixture salons in three pages (%j)', async filters => {
    const fixture = Array.from({ length: 30 }, (_, index) => ({ ...mockShop, shop_id: index + 1 }));
    const ids = [];
    for (let page = 1; page <= 3; page++) {
      dc();
      db.query.mockResolvedValueOnce({ rows: [{ count: '30' }] })
        .mockImplementationOnce(async (sql, params) => {
          expect(sql).toContain('vsd.shop_id ASC LIMIT');
          const [limit, offset] = params.slice(-2).map(Number);
          expect(limit).toBe(10);
          expect(offset).toBe((page - 1) * 10);
          if (filters.city) expect(params.slice(0, 3)).toEqual(['%Pune%', '%Salon%', 'Hair']);
          return { rows: fixture.slice(offset, offset + limit) };
        });
      const res = await request(app).get('/api/customer/shops').query({ ...filters, page, limit: 10 }).set(authHeader(makeCustomerToken()));
      expect(res.statusCode).toBe(200);
      expect(res.body.data.pagination).toEqual({ total: 30, page, limit: 10, totalPages: 3 });
      ids.push(...res.body.data.shops.map(shop => shop.shop_id));
    }
    expect(ids).toEqual(fixture.map(shop => shop.shop_id));
  });

  test.each([undefined, 'Hair'])('sorts by eligible minimum price before pagination (category %s)', async category => {
    dc();
    db.query.mockResolvedValueOnce({ rows: [{ count: '12' }] })
      .mockResolvedValueOnce({ rows: [{ ...mockShop, min_price: 125.50 }, { ...mockShop, shop_id: 2, min_price: null }] });

    const res = await request(app).get('/api/customer/shops')
      .query({ latitude: '18.5', longitude: '73.8', city: 'Pune', search: 'Salon', category, sort_by: 'price', page: 2, limit: 10 })
      .set(authHeader(makeCustomerToken()));

    expect(res.statusCode).toBe(200);
    expect(res.body.data.pagination).toEqual({ total: 12, page: 2, limit: 10, totalPages: 2 });
    expect(res.body.data.shops.map(shop => shop.min_price)).toEqual([125.50, null]);
    const [countSql, countParams] = db.query.mock.calls[1];
    const [sql, params] = db.query.mock.calls[2];
    expect(countSql).not.toContain('min_price');
    expect(countParams).toEqual([18.5, 73.8, '%Pune%', '%Salon%', ...(category ? [category] : [])]);
    expect(params).toEqual([...countParams, '10', 10]);
    const priceSql = sql.slice(sql.indexOf('SELECT MIN(vs.price)'), sql.indexOf('AS min_price'));
    expect(priceSql).toContain('vs.is_available = true');
    expect(priceSql).toContain("vs.status = 'active'");
    expect(priceSql).toContain("sm.status = 'active'");
    expect(priceSql).toContain('vs.price > 0');
    if (category) {
      expect(priceSql).toContain('sm.category = $5');
      expect(countSql).toContain('sm.category = $5');
    } else {
      expect(priceSql).not.toContain('sm.category');
    }
    expect(sql).toContain('ORDER BY min_price ASC NULLS LAST, vsd.shop_id ASC LIMIT');
  });

  test('service search and Open Now share the same filters and IST instant across count and page', async () => {
    dc();
    db.query.mockResolvedValueOnce({ rows: [{ count: '11' }] })
      .mockResolvedValueOnce({ rows: [{ ...mockShop, operating_status: 'open', min_price: 199 }] });
    const res = await request(app).get('/api/customer/shops')
      .query({ search: ' Haircut ', category: 'Hair', open_now: 'true', sort_by: 'price', page: 2, limit: 10 })
      .set(authHeader(makeCustomerToken()));
    expect(res.statusCode).toBe(200);
    expect(res.body.data.pagination).toEqual({ total: 11, page: 2, limit: 10, totalPages: 2 });
    expect(res.body.data.shops[0].operating_status).toBe('open');
    const [count, countParams] = db.query.mock.calls[1];
    const [listing, listingParams] = db.query.mock.calls[2];
    expect(countParams).toEqual(['%Haircut%', 'Hair', expect.any(String)]);
    expect(listingParams).toEqual([...countParams, '10', 10]);
    for (const sql of [count, listing]) {
      expect(sql).toContain('sm.service_name ILIKE $1');
      expect(sql).toContain('sm.category = $2');
      expect(sql).toContain('vs.is_available = true');
      expect(sql).toContain("sm.status = 'active'");
      expect(sql).toContain("$3::timestamptz AT TIME ZONE 'Asia/Kolkata'");
      expect(sql).toContain("hours.operating_status = 'open'");
      expect(sql).toContain('vendor_holidays');
      expect(sql).toContain('vendor_early_closures');
    }
    expect(listing).toContain('ORDER BY min_price ASC NULLS LAST, vsd.shop_id ASC LIMIT $4 OFFSET $5');
  });

  test.each([undefined, 'false'])('keeps closed salons without the Open Now filter (%s)', async open_now => {
    dc();
    db.query.mockResolvedValueOnce({ rows: [{ count: '1' }] })
      .mockResolvedValueOnce({ rows: [{ ...mockShop, operating_status: 'closed' }] });
    const res = await request(app).get('/api/customer/shops')
      .query({ open_now, search: '  ' }).set(authHeader(makeCustomerToken()));
    expect(res.statusCode).toBe(200);
    expect(res.body.data.shops[0].operating_status).toBe('closed');
    expect(db.query.mock.calls[1][1]).toEqual([]);
    expect(db.query.mock.calls[2][0]).not.toContain("hours.operating_status = 'open'");
    expect(db.query.mock.calls[2][0]).not.toContain('sm.service_name ILIKE');
  });

  test('rejects an invalid Open Now filter before querying shops', async () => {
    dc();
    const res = await request(app).get('/api/customer/shops')
      .query({ open_now: 'invalid' }).set(authHeader(makeCustomerToken()));
    expect(res.statusCode).toBe(400);
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  test('preserves location, city, search, category, sort and pagination parameters', async () => {
    dc();
    db.query.mockResolvedValueOnce({ rows: [{ count: '12' }] })
      .mockResolvedValueOnce({ rows: [mockShop] });
    const res = await request(app).get('/api/customer/shops')
      .query({ latitude: '18.5', longitude: '73.8', city: 'Pune', search: 'salon', category: 'Hair', sort_by: 'distance', page: '2', limit: '5' })
      .set(authHeader(makeCustomerToken()));
    expect(res.statusCode).toBe(200);
    expect(res.body.data.pagination).toEqual({ total: 12, page: 2, limit: 5, totalPages: 3 });
    expect(db.query).toHaveBeenCalledTimes(3);
    const [sql, params] = db.query.mock.calls[2];
    expect(sql).toContain('ORDER BY distance ASC NULLS LAST');
    expect(sql).toContain('LIMIT $6 OFFSET $7');
    expect(params).toEqual([18.5, 73.8, '%Pune%', '%salon%', 'Hair', '5', 5]);
  });

  test('should return list of approved shops', async () => {
    // Arrange — controller: countQuery first, then shops list
    //   Response shape: { data: { shops: [...], pagination: {...} } }
    const token = makeCustomerToken();
    dc();
    db.query
      .mockResolvedValueOnce({ rows: [{ count: '2' }] })
      .mockResolvedValueOnce({ rows: [mockShop, { ...mockShop, shop_id: 2, shop_name: 'Barber Pro' }] });

    // Act
    const res = await request(app)
      .get('/api/customer/shops')
      .set(authHeader(token));

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveProperty('shops');
    expect(Array.isArray(res.body.data.shops)).toBe(true);
    expect(res.body.data.pagination).toBeDefined();
  });

  test('should support city filter query param', async () => {
    const token = makeCustomerToken();
    dc();
    db.query
      .mockResolvedValueOnce({ rows: [{ count: '1' }] })
      .mockResolvedValueOnce({ rows: [mockShop] });

    const res = await request(app)
      .get('/api/customer/shops?city=Mumbai')
      .set(authHeader(token));

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.shops.length).toBe(1);
  });

  test('should return 401 without token', async () => {
    const res = await request(app).get('/api/customer/shops');
    expect(res.statusCode).toBe(401);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/customer/shops/:shopId
// ──────────────────────────────────────────────────────────────────────────────

describe('GET /api/customer/shops/:shopId', () => {
  test('should return shop details for a valid shopId', async () => {
    // Arrange — controller makes 4 db.query calls:
    //   1. shop details (JOIN users + vendor_shop_details + vendor_metrics + user_profiles)
    //   2. shop images  (vendor_documents)
    //   3. shop services (vendor_services JOIN services_master)
    //   4. recent reviews
    const token = makeCustomerToken();
    dc();
    const image = { document_id: 2, document_url: 'cover.jpg', is_primary: true };
    const service = { vendor_service_id: 1, service_name: 'Haircut', price: 250 };
    const review = { review_id: 3, rating: 5, customer_name: 'Priya Shah', customer_photo: 'private.jpg' };
    let resolveImages;
    db.query
      .mockResolvedValueOnce({ rows: [mockShop] })
      .mockImplementationOnce(() => new Promise(resolve => { resolveImages = resolve; }))
      .mockResolvedValueOnce({ rows: [service] })
      .mockImplementationOnce(async () => {
        // Images cannot finish until the independent reviews query starts.
        resolveImages({ rows: [image] });
        return { rows: [review] };
      });

    // Act
    const res = await request(app)
      .get('/api/customer/shops/1')
      .set(authHeader(token));

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveProperty('shop_id');
    expect(res.body.data).toEqual({
      ...mockShop, images: [image], services: [service],
      reviews: [{ review_id: 3, rating: 5, customer_name: 'Priya S.' }]
    });
    expect(db.query.mock.calls[1][0]).not.toMatch(/phone_number|owner_name/);
    expect(db.query.mock.calls[4][0]).not.toContain('profile_picture');
    expect(db.query).toHaveBeenCalledTimes(5); // auth + four reads
  });

  test('should return 404 for a non-existent shop', async () => {
    const token = makeCustomerToken();
    dc();
    db.query.mockResolvedValueOnce({ rows: [] });

    const res = await request(app)
      .get('/api/customer/shops/9999')
      .set(authHeader(token));

    expect(res.statusCode).toBe(404);
    expect(res.body.success).toBe(false);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/customer/shops/:shopId/available-slots
// ──────────────────────────────────────────────────────────────────────────────

describe('GET /api/customer/shops/:shopId/available-slots', () => {
  test('should return available time slots for a shop on a date', async () => {
    // Arrange — slotService makes 4 db.query calls:
    //   1. shop meta (vendor_shop_details)
    //   2. full-day holidays (vendor_holidays)
    //   3. partial-day closures (vendor_early_closures)
    //   4. existing bookings
    //
    // IMPORTANT: weekly_holiday must be null (not []) — slotService calls
    //            weekly_holiday.toLowerCase() which throws on an array.
    const token = makeCustomerToken();
    dc();
    db.query
      .mockResolvedValueOnce({ rows: [{ ...mockShop, user_id: 5, vendor_id: 5 }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    // Act
    const res = await request(app)
      .get('/api/customer/shops/1/available-slots?date=2026-12-25')
      .set(authHeader(token));

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveProperty('available_slots');
    expect(db.query).toHaveBeenCalledTimes(5); // auth + four slot reads
  });

  test('returns 404 without querying shop details twice', async () => {
    dc();
    db.query.mockResolvedValueOnce({ rows: [] });
    const res = await request(app)
      .get('/api/customer/shops/9999/available-slots?date=2026-12-25')
      .set(authHeader(makeCustomerToken()));
    expect(res.statusCode).toBe(404);
    expect(db.query).toHaveBeenCalledTimes(2); // auth + shop lookup
  });

  test('should return 401 without token', async () => {
    const res = await request(app).get('/api/customer/shops/1/available-slots?date=2026-12-25');
    expect(res.statusCode).toBe(401);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// POST /api/customer/bookings
// ──────────────────────────────────────────────────────────────────────────────

describe('POST /api/customer/bookings', () => {
  let mockClient;

  beforeEach(() => {
    mockClient = db.__mockClient;
    db.pool.connect.mockResolvedValue(mockClient);
  });

  test('should create a booking successfully', async () => {
    // Arrange
    // createBooking uses client.query for the transaction (9 calls) then
    // db.query for the final bookingData fetch (1 call).
    //
    // client.query sequence:
    //   BEGIN → vendorCheck → shopDetails → serviceRow(x1) →
    //   day lock → capacity and shop hours → INSERT booking →
    //   INSERT booking_services(x1) → COMMIT
    //
    // booking_date must be FUTURE (controller rejects past dates).
    const token = makeCustomerToken(10);
    const bDate = futureDate();
    dc();

    mockClient.query
      .mockResolvedValueOnce({ rows: [] })                                                // BEGIN
      .mockResolvedValueOnce({ rows: [{ user_id: 5 }] })                                 // vendorCheck
      .mockResolvedValueOnce({ rows: [{ no_of_seats: 2, shop_id: 1 }] })                 // shopDetails
      .mockResolvedValueOnce({ rows: [{ vendor_service_id: 1, service_id: 1, price: 250, service_name: 'Haircut', default_duration_minutes: 60 }] }) // serviceRow
      .mockResolvedValueOnce({ rows: [{}] }) // day lock
      .mockResolvedValueOnce({ rows: [{ close_time: '21:00:00' }] })                     // shopHours
      .mockResolvedValueOnce({ rows: [{ booking_id: 100 }] })                            // INSERT booking
      .mockResolvedValueOnce({ rows: [] })                                                // INSERT booking_services
      .mockResolvedValueOnce({ rows: [{
      booking_id:   100,
      customer_id:  10,
      vendor_id:    5,
      shop_id:      1,
      booking_date: bDate,
      time_slot:    '10:00:00',
      status:       'pending',
      total_price:  250,
      shop_name:    'Test Salon',
    }] })
      .mockResolvedValueOnce({ rows: [] }); // COMMIT
    db.query.mockResolvedValueOnce({ rows: [] });

    // Act
    const res = await request(app)
      .post('/api/customer/bookings')
      .set(authHeader(token))
      .send({
        vendor_id:    5,
        booking_date: bDate,
        booking_time: '10:00',
        services:     [{ service_id: 1 }],
        notes:        'Please be on time',
      });

    // Assert
    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveProperty('booking_id');
    const [lookup] = mockClient.query.mock.calls.find(([sql]) => sql.includes('FROM vendor_services vs'));
    expect(lookup).toContain('COALESCE(vs.duration_minutes, sm.default_duration_minutes, 30)');
    const [, values] = mockClient.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO booking_services'));
    expect(values.slice(-2)).toEqual(['11:00:00', 60]);
  });

  test('should return 400 when vendor_id is missing', async () => {
    const token = makeCustomerToken();
    dc();

    const res = await request(app)
      .post('/api/customer/bookings')
      .set(authHeader(token))
      .send({ booking_date: futureDate(), booking_time: '10:00', services: [1] });

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('should return 401 without token', async () => {
    const res = await request(app)
      .post('/api/customer/bookings')
      .send({ vendor_id: 5 });

    expect(res.statusCode).toBe(401);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/customer/bookings
// ──────────────────────────────────────────────────────────────────────────────

describe('GET /api/customer/bookings', () => {
  test('should return all bookings for the authenticated customer', async () => {
    // Arrange — controller: countQuery first, then paginated list
    //   Response shape: { data: { bookings: [...], pagination: {...} } }
    const token = makeCustomerToken(10);
    dc();
    db.query
      .mockResolvedValueOnce({ rows: [{ count: '1' }] })  // count query
      .mockResolvedValueOnce({ rows: [mockBooking] });     // list query

    // Act
    const res = await request(app)
      .get('/api/customer/bookings')
      .set(authHeader(token));

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveProperty('bookings');
    expect(Array.isArray(res.body.data.bookings)).toBe(true);
    expect(res.body.data.pagination).toBeDefined();
  });

  test('should support status filter', async () => {
    const token = makeCustomerToken(10);
    dc();
    db.query
      .mockResolvedValueOnce({ rows: [{ count: '1' }] })
      .mockResolvedValueOnce({ rows: [mockBooking] });

    const res = await request(app)
      .get('/api/customer/bookings?status=confirmed')
      .set(authHeader(token));

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveProperty('bookings');
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/customer/bookings/:bookingId
// ──────────────────────────────────────────────────────────────────────────────

describe('GET /api/customer/bookings/:bookingId', () => {
  test.each(['confirmed', 'pending', 'cancelled', 'completed', 'no_show'])(
    'only confirmed customers receive the salon phone (%s)', async status => {
      dc();
      const phone = '+919000000001';
      db.query.mockResolvedValueOnce({ rows: [{ ...mockBooking, booking_status: status, vendor_phone: phone }] })
        .mockResolvedValueOnce({ rows: [] });
      const res = await request(app).get('/api/customer/bookings/100').set(authHeader(makeCustomerToken(10)));
      expect(res.statusCode).toBe(200);
      expect(res.body.data.vendor_phone).toBe(status === 'confirmed' ? phone : null);
      expect(db.query.mock.calls[1][0]).toContain('b.user_id = $2');
    }
  );
  test('should return booking details for valid bookingId', async () => {
    // Arrange
    const token = makeCustomerToken(10);
    dc();
    db.query
      .mockResolvedValueOnce({ rows: [mockBooking] })
      .mockResolvedValueOnce({ rows: mockBooking.services });

    // Act
    const res = await request(app)
      .get('/api/customer/bookings/100')
      .set(authHeader(token));

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveProperty('booking_id');
  });

  test('should return 404 for non-existent booking', async () => {
    const token = makeCustomerToken(10);
    dc();
    db.query.mockResolvedValueOnce({ rows: [] });

    const res = await request(app)
      .get('/api/customer/bookings/9999')
      .set(authHeader(token));

    expect(res.statusCode).toBe(404);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// PUT /api/customer/bookings/:bookingId/cancel
// ──────────────────────────────────────────────────────────────────────────────

describe('PUT /api/customer/bookings/:bookingId/cancel', () => {
  test('should cancel a confirmed booking successfully', async () => {
    // Arrange — cancelBooking uses db.query (NO pool.connect transaction).
    //   Sequence (4 db.query calls after device check):
    //   1. SELECT booking (ownership + status check)
    //   2. UPDATE booking_status = 'cancelled'
    //   3. UPDATE vendor_metrics (cancelled_bookings++)
    //   4. SELECT vendor FCM token (inside notification try/catch — still consumes slot)
    const token = makeCustomerToken(10);
    dc();
    db.query
      .mockResolvedValueOnce({ rows: [{ booking_id: 100, vendor_id: 5, booking_status: 'confirmed', booking_date: '2026-12-25' }] })
      .mockResolvedValueOnce({ rows: [{ booking_id: 100 }] })   // UPDATE booking
      .mockResolvedValueOnce({ rows: [] })   // UPDATE vendor_metrics
      .mockResolvedValueOnce({ rows: [] });  // SELECT vendor FCM (empty → skip firebase)

    // Act
    const res = await request(app)
      .put('/api/customer/bookings/100/cancel')
      .set(authHeader(token))
      .send({ cancellation_reason: 'Change of plans' });

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.message).toMatch(/cancel/i);
  });

  test('should return 400 when cancellation_reason is missing', async () => {
    const token = makeCustomerToken(10);
    dc();

    const res = await request(app)
      .put('/api/customer/bookings/100/cancel')
      .set(authHeader(token))
      .send({});

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// POST /api/customer/reviews
// ──────────────────────────────────────────────────────────────────────────────

describe('POST /api/customer/reviews', () => {
  test('should add a review for a completed booking', async () => {
    // Arrange — addReview uses db.query (NO pool.connect transaction).
    //   Sequence (5 db.query calls after device check):
    //   1. SELECT booking (existence + booking_status = 'completed')
    //   2. SELECT existing review (duplicate guard)
    //   3. INSERT review RETURNING review_id
    //   4. SELECT vendor_metrics (current average_rating & total_reviews)
    //   5. UPDATE vendor_metrics (new computed average)
    const token = makeCustomerToken(10);
    dc();
    db.query
      .mockResolvedValueOnce({ rows: [{ vendor_id: 5, booking_status: 'completed' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ review_id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ average_rating: '4.5', total_reviews: '10' }] })
      .mockResolvedValueOnce({ rows: [] });

    // Act
    const res = await request(app)
      .post('/api/customer/reviews')
      .set(authHeader(token))
      .send({ booking_id: 100, rating: 5, review_text: 'Excellent service!' });

    // Assert
    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveProperty('review_id');
  });

  test('should return 400 when booking_id or rating is missing', async () => {
    const token = makeCustomerToken(10);
    dc();

    const res = await request(app)
      .post('/api/customer/reviews')
      .set(authHeader(token))
      .send({ rating: 5 }); // missing booking_id

    expect(res.statusCode).toBe(400);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/customer/categories
// ──────────────────────────────────────────────────────────────────────────────

describe('GET /api/customer/categories', () => {
  test('should return all active service categories', async () => {
    // Arrange
    const token = makeCustomerToken();
    dc();
    db.query.mockResolvedValueOnce({
      rows: [
        { category_id: 1, category_name: 'Hair', icon: 'hair.png' },
        { category_id: 2, category_name: 'Beard', icon: 'beard.png' },
      ],
    });

    // Act
    const res = await request(app)
      .get('/api/customer/categories')
      .set(authHeader(token));

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBe(2);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/customer/categories/:category/services
// ──────────────────────────────────────────────────────────────────────────────

describe('GET /api/customer/categories/:category/services', () => {
  test('should return services under a category', async () => {
    // Arrange
    const token = makeCustomerToken();
    dc();
    db.query.mockResolvedValueOnce({
      rows: [{ service_id: 1, service_name: 'Haircut', category: 'Hair', base_price: 250 }],
    });

    // Act
    const res = await request(app)
      .get('/api/customer/categories/Hair/services')
      .set(authHeader(token));

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/customer/notifications
// ──────────────────────────────────────────────────────────────────────────────

describe('GET /api/customer/notifications', () => {
  test('preserves user-scoped notification counts and pagination', async () => {
    dc();
    db.query.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ count: '12' }] })
      .mockResolvedValueOnce({ rows: [{ count: '3' }] });
    const res = await request(app).get('/api/customer/notifications?page=3&limit=5')
      .set(authHeader(makeCustomerToken()));
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ notifications: [], unread_count: 3, pagination: { total: 12, page: 3, limit: 5, totalPages: 3 } });
    expect(db.query).toHaveBeenCalledTimes(4);
    expect(db.query.mock.calls[1][1]).toEqual([10, '5', 10]);
    expect(db.query.mock.calls[2][1]).toEqual([10]);
    expect(db.query.mock.calls[3][1]).toEqual([10]);
  });

  test('should return notifications for the customer', async () => {
    // Arrange — controller makes 3 db.query calls:
    //   1. SELECT notifications (paginated list)
    //   2. SELECT COUNT(*) total
    //   3. SELECT COUNT(*) unread (is_read = false)
    //   Response shape: { data: { notifications: [...], unread_count: N, pagination: {...} } }
    const token = makeCustomerToken(10);
    dc();
    db.query
      .mockResolvedValueOnce({ rows: [{ notification_id: 1, title: 'Booking Confirmed', body: 'Your booking is confirmed', is_read: false }] })
      .mockResolvedValueOnce({ rows: [{ count: '1' }] })
      .mockResolvedValueOnce({ rows: [{ count: '1' }] });

    // Act
    const res = await request(app)
      .get('/api/customer/notifications')
      .set(authHeader(token));

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveProperty('notifications');
    expect(Array.isArray(res.body.data.notifications)).toBe(true);
    expect(res.body.data).toHaveProperty('unread_count');
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// PUT /api/customer/notifications/:notificationId/read
// ──────────────────────────────────────────────────────────────────────────────

describe('PUT /api/customer/notifications/:notificationId/read', () => {
  test('should mark a notification as read', async () => {
    // Arrange
    const token = makeCustomerToken(10);
    dc();
    db.query.mockResolvedValueOnce({ rows: [] });

    // Act
    const res = await request(app)
      .put('/api/customer/notifications/1/read')
      .set(authHeader(token));

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// PUT /api/customer/notifications/read-all
// ──────────────────────────────────────────────────────────────────────────────

describe('PUT /api/customer/notifications/read-all', () => {
  test('should mark all notifications as read', async () => {
    // Arrange
    const token = makeCustomerToken(10);
    dc();
    db.query.mockResolvedValueOnce({ rows: [] });

    // Act
    const res = await request(app)
      .put('/api/customer/notifications/read-all')
      .set(authHeader(token));

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// PUT /api/customer/fcm-token
// ──────────────────────────────────────────────────────────────────────────────

describe('PUT /api/customer/fcm-token', () => {
  test('should update FCM token successfully', async () => {
    // Arrange
    const token = makeCustomerToken(10);
    dc();
    db.query.mockResolvedValueOnce({ rows: [] });

    // Act
    const res = await request(app)
      .put('/api/customer/fcm-token')
      .set(authHeader(token))
      .send({ fcm_token: 'new-fcm-token-abc123' });

    // Assert
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('should return 400 when fcm_token is missing', async () => {
    const token = makeCustomerToken(10);
    dc();

    const res = await request(app)
      .put('/api/customer/fcm-token')
      .set(authHeader(token))
      .send({});

    expect(res.statusCode).toBe(400);
  });
});
