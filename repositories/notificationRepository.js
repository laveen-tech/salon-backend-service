const db = require('../config/database');

async function getNotificationRows(userId, page, limit) {
    const offset = (page - 1) * limit;

    const result = await db.query(
        `SELECT * FROM notifications 
       WHERE user_id = $1 
       ORDER BY created_at DESC 
       LIMIT $2 OFFSET $3`,
        [userId, limit, offset]
    );

    const total = await db.query(
        'SELECT COUNT(*) FROM notifications WHERE user_id = $1',
        [userId]
    );

    const unreadCount = await db.query(
        'SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND is_read = false',
        [userId]
    );

    return { result, total, unreadCount };
}

module.exports = { getNotificationRows };
