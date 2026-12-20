const db = require('../config/database');
const admin = require('../config/firebase');

// Notification delivery must not change the outcome of the business operation.
async function notifyUser({ userId, title, message, type, data = {} }) {
  try {
    await db.query(
      'INSERT INTO notifications (user_id, title, message, notification_type, is_read, created_at) VALUES ($1,$2,$3,$4,false,NOW())',
      [userId, title, message, type]
    );
  } catch (error) {
    console.warn('Notification history insert failed:', error.message);
  }
  try {
    const result = await db.query(
      'SELECT fcm_token FROM user_profiles WHERE user_id=$1 AND is_current=true',
      [userId]
    );
    const token = result.rows[0]?.fcm_token;
    if (!token || !admin.apps.length) return;
    const payload = Object.fromEntries(Object.entries(data).map(([key, value]) => [key, String(value)]));
    await admin.messaging().send({
      token,
      notification: { title, body: message },
      data: { ...payload, type, title, body: message },
    });
  } catch (error) {
    console.warn('Notification push failed:', error.message);
  }
}

module.exports = { notifyUser };
