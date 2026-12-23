const { getNotificationRows } = require('../repositories/notificationRepository');

async function loadNotifications(userId, page, limit) {
  const { result, total, unreadCount } = await getNotificationRows(userId, page, limit);
  return {
    notifications: result.rows,
    unread_count: parseInt(unreadCount.rows[0].count),
    pagination: {
      total: parseInt(total.rows[0].count),
      page: parseInt(page),
      limit: parseInt(limit),
      totalPages: Math.ceil(parseInt(total.rows[0].count) / limit)
    }
  };
}

module.exports = { loadNotifications };
