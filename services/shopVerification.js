const db = require('../config/database');

/** Mark a previously live shop as awaiting review after a vendor adds media. */
const markShopPartiallyApprovedIfLive = async (vendorId, transactionClient) => {
  const ownsTransaction = !transactionClient;
  const client = transactionClient || await db.pool.connect();
  try {
    if (ownsTransaction) await client.query('BEGIN');
    const shop = await client.query(
      `SELECT verification_status FROM vendor_shop_details WHERE user_id = $1 FOR UPDATE`,
      [vendorId]
    );
    if (['approved', 'partially_approved'].includes(shop.rows[0]?.verification_status)) {
      await client.query(
        `UPDATE vendor_shop_details
         SET verification_status = 'partially_approved', updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1`,
        [vendorId]
      );
    }
    if (ownsTransaction) await client.query('COMMIT');
  } catch (error) {
    if (ownsTransaction) await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    if (ownsTransaction) client.release();
  }
};

/** Re-evaluate a live shop after an active verification item is removed. */
const recalculateLiveShopStatus = async (vendorId, transactionClient) => {
  const ownsTransaction = !transactionClient;
  const client = transactionClient || await db.pool.connect();
  try {
    if (ownsTransaction) await client.query('BEGIN');
    const shop = await client.query(
      `SELECT verification_status FROM vendor_shop_details WHERE user_id = $1 FOR UPDATE`,
      [vendorId]
    );
    if (['approved', 'partially_approved'].includes(shop.rows[0]?.verification_status)) {
      const items = await client.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE verification_status = 'approved')::int AS approved
         FROM vendor_documents WHERE vendor_id = $1 AND status = 'active'`,
        [vendorId]
      );
      const status = items.rows[0].total > 0 && items.rows[0].approved === items.rows[0].total
        ? 'approved'
        : 'partially_approved';
      await client.query(
        `UPDATE vendor_shop_details SET verification_status = $1, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $2`,
        [status, vendorId]
      );
    }
    if (ownsTransaction) await client.query('COMMIT');
  } catch (error) {
    if (ownsTransaction) await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    if (ownsTransaction) client.release();
  }
};

/** Soft-delete a media row and update its live shop status atomically. */
const removeVerificationItem = async (vendorId, documentId) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const removed = await client.query(
      `UPDATE vendor_documents SET status = 'inactive', deleted_at = NOW()
       WHERE document_id = $1 AND vendor_id = $2 AND status = 'active'
       RETURNING document_id`,
      [documentId, vendorId]
    );
    if (removed.rows.length === 0) {
      await client.query('ROLLBACK');
      return false;
    }
    await recalculateLiveShopStatus(vendorId, client);
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  markShopPartiallyApprovedIfLive,
  recalculateLiveShopStatus,
  removeVerificationItem,
};
