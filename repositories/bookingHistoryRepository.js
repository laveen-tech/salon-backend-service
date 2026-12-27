const db = require('../config/database');

async function findCustomerBookings(customerId, { status, page, limit }) {
    const offset = (page - 1) * limit;

    console.log('📋 Fetching bookings for customer:', customerId);
    console.log('Status filter:', status);
    console.log('Page:', page, 'Limit:', limit);

    // ✅ Main query - Fixed JOIN conditions
    let query = `SELECT 
    b.booking_id,
    b.user_id AS customer_id,
    b.vendor_id,
    vsd.shop_id,
    TO_CHAR(b.booking_date, 'YYYY-MM-DD') AS booking_date,
    b.booking_time AS time_slot,
    CAST(b.total_amount AS DECIMAL(10,2)) AS total_price,
    b.booking_status AS status,
    b.payment_status,
    b.payment_method,
    cp.name AS customer_name,
    vsd.shop_name,
    TO_CHAR((b.created_at AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
    
    COALESCE(
      (SELECT SUM(bs.duration_minutes)
       FROM booking_services bs
       WHERE bs.booking_id = b.booking_id AND bs.status = 'active'),
      0
    ) AS total_duration,
    
    (
      SELECT COALESCE(
        (SELECT json_agg(svc)
         FROM (
           SELECT 
             json_build_object(
               'service_id', bs.service_id,
               'service_name', bs.service_name,
               'price', CAST(bs.service_price AS DECIMAL(10,2)),
               'duration', bs.duration_minutes,
               'start_time', bs.start_time::TEXT,
               'end_time', bs.end_time::TEXT
             ) AS svc
           FROM booking_services bs
           WHERE bs.booking_id = b.booking_id 
             AND bs.status = 'active'
           ORDER BY bs.start_time
         ) ordered_services
        ),
        '[]'::json
      )
    ) AS services

  FROM bookings b
  INNER JOIN vendor_shop_details vsd 
    ON vsd.user_id = b.vendor_id
  INNER JOIN users cu 
    ON cu.user_id = b.user_id
  LEFT JOIN user_profiles cp 
    ON cp.user_id = cu.user_id AND cp.is_current = true

  WHERE b.user_id = $1
    AND b.booking_status != 'deleted'
    `;

    const params = [customerId];
    let paramCount = 2;

    // Add status filter if provided
    if (status) {
      query += ` AND b.booking_status = $${paramCount}`;
      params.push(status);
      paramCount++;
    }

    console.log('Query params:', params);

    // Get total count for pagination
    const countQuery = `
      SELECT COUNT(*) 
      FROM bookings b
      WHERE b.user_id = $1 
        AND b.status = 'active'
      ${status ? `AND b.booking_status = $${params.length > 1 ? 2 : 1}` : ''}
    `;

    const countResult = await db.query(
        countQuery,
        status ? [customerId, status] : [customerId]
    );
    const total = parseInt(countResult.rows[0].count, 10);

    console.log('Total bookings found:', total);

    // Add pagination
    query += `
      ORDER BY b.booking_date DESC, b.booking_time DESC
      LIMIT $${paramCount} OFFSET $${paramCount + 1}
    `;
    params.push(parseInt(limit), parseInt(offset));

    console.log('Final query params:', params);

    // Execute query
    const result = await db.query(query, params);

    console.log('Bookings retrieved:', result.rows.length);

    return { rows: result.rows, total };
}

const vendorCustomerFields = `
        (b.user_id = b.vendor_id) AS is_offline,
        CASE WHEN b.user_id = b.vendor_id THEN
          COALESCE(b.guest_name, substring(to_jsonb(b.customer_notes)->>0 from '^Walk-in: (.*?) [|] Phone:'), 'Guest')
        ELSE up.name END AS customer_name`;

// Legacy walk-ins embedded a phone number in the notes field.
function vendorBookingResponse(row, { details = false } = {}) {
  const booking = { ...row };
  delete booking.customer_email;
  delete booking.customer_photo;
  const offline = booking.is_offline || booking.user_id === booking.vendor_id;
  if (!details || booking.booking_status !== 'confirmed' || offline) {
    delete booking.customer_phone;
  }
  if (offline) {
    delete booking.customer_notes;
  }
  return booking;
}

async function findVendorBookings(vendorId, { status, date_from, date_to, booking_date, page, limit }) {
    const offset = (page - 1) * limit;

    let query = `
      SELECT
        b.*,
        ${vendorCustomerFields},
        (SELECT COUNT(*) FROM booking_services bs
         WHERE bs.booking_id = b.booking_id AND bs.status = 'active') as services_count,
        COALESCE(
          (SELECT json_agg(json_build_object(
            'service_name', bs2.service_name,
            'price', bs2.service_price,
            'duration_minutes', bs2.duration_minutes
          ))
           FROM booking_services bs2
           WHERE bs2.booking_id = b.booking_id AND bs2.status = 'active'),
          '[]'::json
        ) as services
      FROM bookings b
      LEFT JOIN user_profiles up ON b.user_id = up.user_id AND up.is_current = true
      WHERE b.vendor_id = $1 AND b.status = 'active'
    `;

    const params = [vendorId];
    let paramCount = 2;

    if (status === 'cancelled') {
      query += " AND b.booking_status IN ('cancelled', 'canceled')";
    } else if (status) {
      query += ` AND b.booking_status = $${paramCount}`;
      params.push(status);
      paramCount++;
    }

    if (booking_date) {
      query += ` AND b.booking_date = $${paramCount}`;
      params.push(booking_date);
      paramCount++;
    } else {
      if (date_from) {
        query += ` AND b.booking_date >= $${paramCount}`;
        params.push(date_from);
        paramCount++;
      }

      if (date_to) {
        query += ` AND b.booking_date <= $${paramCount}`;
        params.push(date_to);
        paramCount++;
      }
    }

    // Count total
    const countQuery = `SELECT COUNT(*) FROM (${query}) as total_count`;
    const countResult = await db.query(countQuery, params);
    const total = parseInt(countResult.rows[0].count);

    // Add pagination
    const order = booking_date
      ? `CASE WHEN (b.booking_date + b.booking_time) >= (NOW() AT TIME ZONE 'Asia/Kolkata')
              THEN 0 ELSE 1 END, b.booking_time ASC, b.booking_id ASC`
      : 'b.booking_date DESC, b.booking_time DESC, b.booking_id DESC';
    query += ` ORDER BY ${order} LIMIT $${paramCount} OFFSET $${paramCount + 1}`;
    params.push(limit, offset);

    const result = await db.query(query, params);

    return { rows: result.rows.map(vendorBookingResponse), total };
}

module.exports = { vendorCustomerFields, vendorBookingResponse, findCustomerBookings, findVendorBookings };
