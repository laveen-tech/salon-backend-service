const { vendorCustomerFields } = require('./bookingHistoryRepository');
const db = require('../config/database');

async function getVendorDashboardRows(vendorId) {
    // Get live stats directly from bookings + reviews tables (source of truth)
    const stats = await db.query(
        `SELECT
        COUNT(b.booking_id)                                                         AS total_bookings,
        COUNT(b.booking_id) FILTER (WHERE b.booking_status = 'completed')          AS completed_bookings,
        COUNT(*) FILTER (WHERE b.booking_status = 'pending') AS pending_bookings,
        COALESCE(SUM(b.total_amount) FILTER (
          WHERE b.booking_status = 'completed'
            AND b.booking_date >= date_trunc('month', (NOW() AT TIME ZONE 'Asia/Kolkata')::date)::date
            AND b.booking_date < (date_trunc('month', (NOW() AT TIME ZONE 'Asia/Kolkata')::date) + INTERVAL '1 month')::date
        ), 0) AS monthly_revenue,
        COUNT(b.booking_id) FILTER (WHERE b.booking_status IN ('rejected','cancelled')) AS cancelled_bookings,
        COALESCE(SUM(b.total_amount) FILTER (WHERE b.booking_status = 'completed'), 0) AS total_revenue,
        COALESCE((SELECT AVG(r.rating) FROM reviews r WHERE r.vendor_id = $1), 0)  AS average_rating,
        COALESCE((SELECT COUNT(*) FROM reviews r WHERE r.vendor_id = $1), 0)       AS total_reviews
      FROM bookings b
      WHERE b.vendor_id = $1 AND b.status = 'active'`,
        [vendorId]
    );

    // Keep vendor_metrics in sync
    if (stats.rows.length > 0) {
      const s = stats.rows[0];
      db.query(
          `INSERT INTO vendor_metrics (vendor_id, total_bookings, completed_bookings, cancelled_bookings, total_revenue, average_rating, total_reviews, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
           ON CONFLICT (vendor_id) DO UPDATE SET
             total_bookings    = EXCLUDED.total_bookings,
             completed_bookings= EXCLUDED.completed_bookings,
             cancelled_bookings= EXCLUDED.cancelled_bookings,
             total_revenue     = EXCLUDED.total_revenue,
             average_rating    = EXCLUDED.average_rating,
             total_reviews     = EXCLUDED.total_reviews,
             updated_at        = NOW()`,
          [vendorId, s.total_bookings, s.completed_bookings, s.cancelled_bookings,
            s.total_revenue, s.average_rating, s.total_reviews]
      ).catch(e => console.warn('vendor_metrics sync warning:', e.message));
    }

    // Get today's bookings
    const todayBookings = await db.query(
        `SELECT 
        b.booking_id,
        b.booking_time,
        b.total_amount,
        b.booking_status,
        ${vendorCustomerFields}
       FROM bookings b
       LEFT JOIN users u ON b.user_id = u.user_id
       LEFT JOIN user_profiles up ON u.user_id = up.user_id AND up.is_current = true
       WHERE b.vendor_id = $1 
         AND b.booking_date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
         AND b.status = 'active'
       ORDER BY b.booking_time ASC`,
        [vendorId]
    );

    // Get total services count
    const servicesCount = await db.query(
        `SELECT COUNT(*) as count
       FROM vendor_services
       WHERE vendor_id = $1 AND status = 'active'`,
        [vendorId]
    );

    // Get upcoming bookings
    const upcomingBookings = await db.query(
        `SELECT 
        b.booking_id,
        b.booking_date,
        b.booking_time,
        b.total_amount,
        b.booking_status,
        ${vendorCustomerFields}
      FROM bookings b
      LEFT JOIN users u ON b.user_id = u.user_id
      LEFT JOIN user_profiles up ON u.user_id = up.user_id AND up.is_current = true
      WHERE b.vendor_id = $1
        AND (
          b.booking_date > (NOW() AT TIME ZONE 'Asia/Kolkata')::date
          OR (b.booking_date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date AND b.booking_time > (NOW() AT TIME ZONE 'Asia/Kolkata')::time)
        )
        AND b.booking_status IN ('confirmed', 'pending')
        AND b.status = 'active'
      ORDER BY b.booking_date ASC, b.booking_time ASC
      LIMIT 10`,
        [vendorId]
    );

    return { stats, todayBookings, servicesCount, upcomingBookings };
}

module.exports = { getVendorDashboardRows };
