const { getVendorDashboardRows } = require('../repositories/vendorDashboardRepository');

async function getVendorDashboardStats(vendorId) {
    const { stats, todayBookings, servicesCount, upcomingBookings } = await getVendorDashboardRows(vendorId);

    const statsData = stats.rows[0] || {
      total_bookings: 0,
      completed_bookings: 0,
      cancelled_bookings: 0,
      average_rating: 0,
      total_reviews: 0,
      total_revenue: 0,
      pending_bookings: 0,
      monthly_revenue: 0
    };

    return {
        total_bookings: parseInt(statsData.total_bookings) || 0,
        completed_bookings: parseInt(statsData.completed_bookings) || 0,
        cancelled_bookings: parseInt(statsData.cancelled_bookings) || 0,
        pending_bookings: parseInt(statsData.pending_bookings) || 0,
        todays_bookings: todayBookings.rows,
        todays_bookings_count: todayBookings.rows.length,
        monthly_revenue: parseFloat(statsData.monthly_revenue) || 0,
        average_rating: parseFloat(statsData.average_rating) || 0,
        total_reviews: parseInt(statsData.total_reviews) || 0,
        total_revenue: parseFloat(statsData.total_revenue) || 0,
        total_services: parseInt(servicesCount.rows[0].count),
        upcoming_bookings: upcomingBookings.rows
    };
}

module.exports = { getVendorDashboardStats };
