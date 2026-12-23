const { getISTDateString } = require('../config/istDateTime');
const { getAdminDashboardRows } = require('../repositories/adminDashboardRepository');

async function loadAdminDashboardStats() {
  const {
    userStats, bookingStats, todayBookingStats, todayUserStats,
    pendingVendors, recentUsers, recentBookings, monthlyRevenue,
    categoriesCount, servicesCount
  } = await getAdminDashboardRows(getISTDateString());

  const todayStats = {
    ...todayBookingStats.rows[0],
    ...todayUserStats.rows[0]
  };

  return {
    userStats: userStats.rows,
    bookingStats: bookingStats.rows[0],
    todayStats: todayStats,
    pendingVendors: Number(pendingVendors.rows[0]?.count || 0),
    recentUsers: recentUsers.rows,
    recentBookings: recentBookings.rows,
    monthlyRevenue: monthlyRevenue.rows,
    categoriesCount: Number(categoriesCount.rows[0]?.count || 0),
    servicesCount: Number(servicesCount.rows[0]?.count || 0),
  };
}

module.exports = { loadAdminDashboardStats };
