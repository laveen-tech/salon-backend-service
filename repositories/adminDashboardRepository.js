const db = require('../config/database');

async function getAdminDashboardRows(today) {
    // User statistics by type
    const userStats = await db.query(`
      SELECT 
        user_type as user_type,
        COUNT(*) as count
      FROM users 
      WHERE status = 'active'
      GROUP BY user_type
    `);

    // Overall Booking Statistics (using 'status' column, not deleted_at)
    const bookingStats = await db.query(`
      SELECT 
        COUNT(*) as total_bookings,
        COUNT(CASE WHEN booking_status = 'completed' THEN 1 END) as completed_bookings,
        COUNT(CASE WHEN booking_status = 'cancelled' THEN 1 END) as cancelled_bookings,
        COUNT(CASE WHEN booking_status = 'pending' THEN 1 END) as pending_bookings,
        COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE 0 END), 0) as total_revenue
      FROM bookings 
      WHERE status = 'active'
    `);

    // Today's Statistics (fixed - separate queries for bookings and users)
    const todayBookingStats = await db.query(`
      SELECT 
        COUNT(*) as bookings,
        COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE 0 END), 0) as revenue,
        COUNT(CASE WHEN booking_status = 'completed' THEN 1 END) as completed,
        COUNT(CASE WHEN booking_status = 'cancelled' THEN 1 END) as cancelled
      FROM bookings
      WHERE created_at::date = $1 AND status = 'active'
    `, [today]);

    const todayUserStats = await db.query(`
      SELECT 
        COUNT(CASE WHEN user_type = 'CUSTOMER' THEN 1 END) as new_customers,
        COUNT(CASE WHEN user_type = 'VENDOR' THEN 1 END) as new_vendors
      FROM users
      WHERE created_at::date = $1 AND status = 'active'
    `, [today]);

    // Pending Vendors (using verification_status, not is_approved)
    const pendingVendors = await db.query(`
      SELECT COUNT(DISTINCT u.user_id) as count
      FROM users u
      LEFT JOIN vendor_shop_details vsd ON u.user_id = vsd.user_id
      WHERE u.user_type = 'VENDOR' 
        AND u.status = 'active'
        AND (vsd.verification_status = 'pending' OR vsd.verification_status IS NULL)
    `);

    // Recent Users (last 10) - using is_current for user_profiles
    const recentUsers = await db.query(`
      SELECT 
        u.user_id,
        up.name,
        u.user_type,
        u.created_at
      FROM users u
      LEFT JOIN user_profiles up ON u.user_id = up.user_id AND up.is_current = true
      WHERE u.status = 'active'
      ORDER BY u.created_at DESC
      LIMIT 10
    `);

    // Recent Bookings (last 10) - using status = 'active'
    const recentBookings = await db.query(`
      SELECT 
        b.booking_id,
        b.booking_date,
        b.total_amount,
        b.booking_status,
        b.payment_status,
        b.created_at,
        cu.email as customer_email,
        cup.name as customer_name,
        v.email as vendor_email,
        vup.name as vendor_name,
        vsd.shop_name
      FROM bookings b
      JOIN users cu ON b.user_id = cu.user_id
      LEFT JOIN user_profiles cup ON cu.user_id = cup.user_id AND cup.is_current = true
      JOIN users v ON b.vendor_id = v.user_id
      LEFT JOIN user_profiles vup ON v.user_id = vup.user_id AND vup.is_current = true
      LEFT JOIN vendor_shop_details vsd ON v.user_id = vsd.user_id
      WHERE b.status = 'active'
      ORDER BY b.created_at DESC
      LIMIT 10
    `);

    // Monthly Revenue Trend (last 6 months) - using status = 'active'
    const monthlyRevenue = await db.query(`
      SELECT 
        TO_CHAR(booking_date, 'Mon YYYY') as month,
        COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE 0 END), 0) as revenue,
        COUNT(*) as bookings
      FROM bookings
      WHERE status = 'active'
        AND booking_date >= CURRENT_DATE - INTERVAL '6 months'
      GROUP BY TO_CHAR(booking_date, 'YYYY-MM'), TO_CHAR(booking_date, 'Mon YYYY')
      ORDER BY TO_CHAR(booking_date, 'YYYY-MM') DESC
      LIMIT 6
    `);

    // Service Categories Count - using status = 'active'
    const categoriesCount = await db.query(`
      SELECT COUNT(*) as count
      FROM service_categories
      WHERE status = 'active'
    `);

    // Services Count - using status = 'active'
    const servicesCount = await db.query(`
      SELECT COUNT(*) as count
      FROM services_master
      WHERE status = 'active'
    `);

    return {
      userStats, bookingStats, todayBookingStats, todayUserStats,
      pendingVendors, recentUsers, recentBookings, monthlyRevenue,
      categoriesCount, servicesCount
    };
}

module.exports = { getAdminDashboardRows };
