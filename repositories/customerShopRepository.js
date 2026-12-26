const db = require('../config/database');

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
        up.name as owner_name,
        u.phone_number as contact_number
      FROM users u
      INNER JOIN vendor_shop_details vsd ON u.user_id = vsd.user_id
      LEFT JOIN vendor_metrics vm ON u.user_id = vm.vendor_id
      LEFT JOIN user_profiles up ON u.user_id = up.user_id AND up.is_current = true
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
        sm.default_duration_minutes as duration_minutes,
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
        up.name as customer_name,
        (SELECT profile_picture FROM user_profiles 
         WHERE user_id = r.user_id AND is_current = true) as customer_photo
      FROM reviews r
      LEFT JOIN user_profiles up ON r.user_id = up.user_id AND up.is_current = true
      WHERE r.vendor_id = $1 AND r.status = 'active'
      ORDER BY r.created_at DESC
      LIMIT 10`, [vendorId]);
}

async function findShops({ city, search, category, sort_by, page, limit, latitude, longitude }) {
    const offset = (page - 1) * limit;
    const hasLocation = latitude && longitude &&
        !isNaN(parseFloat(latitude)) &&
        !isNaN(parseFloat(longitude));

    let query = `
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
           AND vs.is_available = true) as services_count
      FROM users u
      INNER JOIN vendor_shop_details vsd ON u.user_id = vsd.user_id
      LEFT JOIN vendor_metrics vm ON u.user_id = vm.vendor_id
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
      query = query.replace(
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
      query = query.replace('vm.total_bookings,', 'vm.total_bookings, NULL as distance,');
    }

    if (city) {
      query += ` AND vsd.city ILIKE $${paramCount}`;
      params.push(`%${city}%`);
      paramCount++;
    }

    if (search) {
      query += ` AND (vsd.shop_name ILIKE $${paramCount} OR vsd.shop_address ILIKE $${paramCount})`;
      params.push(`%${search}%`);
      paramCount++;
    }

    if (category) {
      query += ` AND EXISTS (
        SELECT 1 FROM vendor_services vs 
        INNER JOIN services_master sm ON vs.service_id = sm.service_id
        WHERE vs.vendor_id = u.user_id 
          AND sm.category = $${paramCount}
          AND vs.status = 'active'
      )`;
      params.push(category);
      paramCount++;
    }

    // Count total
    const countQuery = `SELECT COUNT(*) FROM (${query}) as total_count`;
    const countResult = await db.query(countQuery, params);
    const total = parseInt(countResult.rows[0].count);

    // Sorting
    switch(sort_by) {
      case 'distance':
        // Only sort by distance if coords available, else fall through to rating
        query += hasLocation
            ? ` ORDER BY distance ASC NULLS LAST`
            : ` ORDER BY vm.average_rating DESC NULLS LAST`;
        break;
      case 'reviews':
        query += ` ORDER BY vm.total_reviews DESC NULLS LAST`;
        break;
      default: // rating
        query += ` ORDER BY vm.average_rating DESC NULLS LAST`;
    }

    query += `, vsd.shop_id ASC LIMIT $${paramCount} OFFSET $${paramCount + 1}`;
    params.push(limit, offset);

    const result = await db.query(query, params);

    return { rows: result.rows, total };
}

module.exports = { findShops, findVisibleShop, getApprovedImages, getAvailableServices, getRecentReviews };
