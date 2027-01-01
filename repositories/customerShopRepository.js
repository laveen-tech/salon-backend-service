const db = require('../config/database');

// Use the same operating status for discovery, filtering and salon details.
// Temporary blocks store the start in "Block: HH:MM - HH:MM" and the end in early_close_time.
function operatingHours(timestamp) {
  return `
    CROSS JOIN (SELECT ${timestamp} AT TIME ZONE 'Asia/Kolkata' AS ist) clock
    CROSS JOIN LATERAL (
      SELECT CASE
        WHEN vsd.open_time IS NULL OR vsd.close_time IS NULL
          OR clock.ist::time < vsd.open_time OR clock.ist::time >= vsd.close_time
          OR lower(trim(vsd.weekly_holiday)) = lower(to_char(clock.ist, 'FMDay'))
          OR EXISTS (
            SELECT 1 FROM vendor_holidays h
            WHERE h.vendor_id = u.user_id AND h.status = 'active'
              AND h.holiday_date = clock.ist::date
          )
          OR EXISTS (
            SELECT 1 FROM vendor_early_closures c
            WHERE c.vendor_id = u.user_id AND c.status = 'active'
              AND c.closure_date = clock.ist::date
              AND CASE
                WHEN c.reason LIKE 'Block:%' THEN
                  clock.ist::time >= substring(c.reason FROM 'Block:[[:space:]]*([01]?[0-9]:[0-5][0-9]|2[0-3]:[0-5][0-9])')::time
                  AND clock.ist::time < c.early_close_time
                ELSE clock.ist::time >= c.early_close_time
              END
          ) THEN 'closed'
        WHEN clock.ist::time >= vsd.break_start_time
          AND clock.ist::time < vsd.break_end_time THEN 'break'
        ELSE 'open'
      END AS operating_status
    ) hours`;
}

function findVisibleShop(shopId) {
  return db.query(`
      SELECT 
        u.user_id as vendor_id,
        vsd.shop_id,
        vsd.shop_name,
        vsd.shop_address,
        vsd.city,
        vsd.state,
        vsd.latitude,
        vsd.longitude,
        vsd.open_time,
        vsd.close_time,
        vsd.break_start_time,
        vsd.break_end_time,
        vsd.weekly_holiday,
        vsd.no_of_seats,
        vsd.no_of_workers,
        vm.average_rating,
        vm.total_reviews,
        vm.total_bookings,
        vm.completed_bookings,
        hours.operating_status
      FROM users u
      INNER JOIN vendor_shop_details vsd ON u.user_id = vsd.user_id
      LEFT JOIN vendor_metrics vm ON u.user_id = vm.vendor_id
      ${operatingHours('statement_timestamp()')}
      WHERE vsd.shop_id = $1 
        AND vsd.status = 'active'
        AND u.status = 'active' 
        AND vsd.verification_status IN ('approved', 'partially_approved')
    `, [shopId]);
}

function getApprovedImages(vendorId) {
  return db.query(`SELECT document_id, document_url, document_type, is_primary
       FROM vendor_documents
       WHERE vendor_id = $1
         AND document_type IN ('shop_profile_image', 'shop_gallery_image')
         AND status = 'active'
         AND verification_status = 'approved'
       ORDER BY is_primary DESC, created_at DESC`, [vendorId]);
}

function getAvailableServices(vendorId) {
  return db.query(`SELECT 
        vs.vendor_service_id,
        sm.service_id,
        sm.service_name,
        sm.service_description as description,
        sm.category,
        vs.price,
        COALESCE(vs.duration_minutes, sm.default_duration_minutes, 30) as duration_minutes,
        vs.is_available
      FROM vendor_services vs
      INNER JOIN services_master sm ON vs.service_id = sm.service_id
      WHERE vs.vendor_id = $1 
        AND vs.status = 'active'
        AND sm.status = 'active'
        AND vs.is_available = true
      ORDER BY sm.category, sm.service_name`, [vendorId]);
}

function getRecentReviews(vendorId) {
  return db.query(`SELECT 
        r.review_id,
        r.rating,
        r.review_text,
        r.created_at,
        up.name as customer_name
      FROM reviews r
      LEFT JOIN user_profiles up ON r.user_id = up.user_id AND up.is_current = true AND up.is_current = true
      WHERE r.vendor_id = $1 AND r.status = 'active'
      ORDER BY r.created_at DESC
      LIMIT 10`, [vendorId]);
}

async function findShops({ city, search, category, sort_by, page, limit, latitude, longitude, openNow = false }) {
    const offset = (page - 1) * limit;
    const hasLocation = latitude && longitude &&
        !isNaN(parseFloat(latitude)) &&
        !isNaN(parseFloat(longitude));

    let columns = `
      SELECT 
        u.user_id as vendor_id,
        vsd.shop_id,
        vsd.shop_name,
        vsd.shop_address,
        vsd.city,
        vsd.state,
        vsd.latitude,
        vsd.longitude,
        vsd.open_time,
        vsd.close_time,
        vsd.break_start_time,
        vsd.break_end_time,
        vsd.weekly_holiday,
        vsd.no_of_seats,
        vsd.no_of_workers,
        vm.average_rating,
        vm.total_reviews,
        vm.total_bookings,
        hours.operating_status,
        (SELECT document_url FROM vendor_documents 
         WHERE vendor_id = u.user_id 
           AND document_type IN ('shop_profile_image', 'shop_gallery_image')
           AND status = 'active' 
           AND verification_status = 'approved'
         ORDER BY is_primary DESC, created_at DESC
         LIMIT 1) as profile_image,
        (SELECT COUNT(*) FROM vendor_services vs 
         WHERE vs.vendor_id = u.user_id 
           AND vs.status = 'active' 
           AND vs.is_available = true) as services_count`;

    const joins = `
      FROM users u
      INNER JOIN vendor_shop_details vsd ON u.user_id = vsd.user_id
      LEFT JOIN vendor_metrics vm ON u.user_id = vm.vendor_id`;
    let filters = `
      WHERE u.user_type = 'VENDOR'
        AND u.status = 'active' 
        AND vsd.status = 'active'
        AND vsd.verification_status IN ('approved', 'partially_approved')
    `;

    const params = [];
    let paramCount = 1;

    // ✅ Inject lat/lng as first params if available
    if (hasLocation) {
      params.push(parseFloat(latitude));  // $1 = lat
      params.push(parseFloat(longitude)); // $2 = lng
      paramCount = 3;

      // Re-inject distance into SELECT
      columns = columns.replace(
          'vm.total_bookings,',
          `vm.total_bookings,
        ROUND(
          6371000 * acos(
            GREATEST(-1, LEAST(1,
              cos(radians($1)) *
              cos(radians(vsd.latitude::float)) *
              cos(radians(vsd.longitude::float) - radians($2)) +
              sin(radians($1)) *
              sin(radians(vsd.latitude::float))
            ))
          )
        )::float as distance,`
      );
    } else {
      columns = columns.replace('vm.total_bookings,', 'vm.total_bookings, NULL as distance,');
    }

    if (city) {
      filters += ` AND vsd.city ILIKE $${paramCount}`;
      params.push(`%${city}%`);
      paramCount++;
    }

    const term = typeof search === 'string' ? search.trim() : '';
    let searchParam;
    if (term) {
      searchParam = `$${paramCount++}`;
      params.push(`%${term}%`);
    }

    const categoryCondition = category ? `AND sm.category = $${paramCount}` : '';
    if (searchParam) {
      filters += ` AND (
        vsd.shop_name ILIKE ${searchParam} OR vsd.shop_address ILIKE ${searchParam}
        OR EXISTS (
          SELECT 1 FROM vendor_services vs
          JOIN services_master sm ON sm.service_id = vs.service_id
          WHERE vs.vendor_id = u.user_id AND vs.status = 'active'
            AND vs.is_available = true AND sm.status = 'active'
            AND sm.service_name ILIKE ${searchParam}
            ${categoryCondition}
        )
      )`;
    }
    if (category) {
      filters += ` AND EXISTS (
        SELECT 1 FROM vendor_services vs 
        INNER JOIN services_master sm ON vs.service_id = sm.service_id
        WHERE vs.vendor_id = u.user_id 
          ${categoryCondition}
          AND vs.status = 'active'
      )`;
      params.push(category);
      paramCount++;
    }

    // Both queries must use the same instant when a boundary falls between them.
    let timestamp = 'statement_timestamp()';
    if (openNow) {
      timestamp = `$${paramCount++}::timestamptz`;
      params.push(new Date().toISOString());
      filters += " AND hours.operating_status = 'open'";
    }
    const from = `${joins} ${operatingHours(timestamp)} ${filters}`;
    const countQuery = `SELECT COUNT(*) FROM (${columns} ${from}) AS total_count`;
    const countResult = await db.query(countQuery, params);
    const total = parseInt(countResult.rows[0].count);

    let query = `${columns},
        (SELECT MIN(vs.price)::double precision
         FROM vendor_services vs
         INNER JOIN services_master sm ON sm.service_id = vs.service_id
         WHERE vs.vendor_id = u.user_id
           AND vs.status = 'active'
           AND vs.is_available = true
           AND sm.status = 'active'
           AND vs.price > 0
           ${categoryCondition}) AS min_price
      ${from}`;

    // Sorting
    switch(sort_by) {
      case 'distance':
        // Only sort by distance if coords available, else fall through to rating
        query += hasLocation
            ? ` ORDER BY distance ASC NULLS LAST`
            : ` ORDER BY vm.average_rating DESC NULLS LAST`;
        break;
      case 'price':
        query += ` ORDER BY min_price ASC NULLS LAST`;
        break;
      case 'reviews':
        query += ` ORDER BY vm.total_reviews DESC NULLS LAST`;
        break;
      default: // rating
        query += ` ORDER BY vm.average_rating DESC NULLS LAST`;
    }

    query += `, vsd.shop_id ASC LIMIT $${paramCount} OFFSET $${paramCount + 1}`;
    const result = await db.query(query, [...params, limit, offset]);

    return { rows: result.rows, total };
}

module.exports = { findShops, findVisibleShop, getApprovedImages, getAvailableServices, getRecentReviews };
