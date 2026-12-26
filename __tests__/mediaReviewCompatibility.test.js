 const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../server');
const db = require('../config/database');

const token = jwt.sign(
  { userId: 99, userType: 'ADMIN', deviceId: 'review-test-device' },
  process.env.JWT_SECRET,
  { expiresIn: '1h' }
);

const authenticateRequest = () => {
  db.query.mockResolvedValueOnce({ rows: [{ device_id: 'review-test-device', status: 'active', user_type: 'ADMIN', session_version: 0 }] });
  return { Authorization: `Bearer ${token}` };
};

beforeEach(() => {
  db.query.mockReset();
  db.pool.connect.mockReset();
  db.__mockClient.query.mockReset();
  db.__mockClient.release.mockReset();
  db.pool.connect.mockResolvedValue(db.__mockClient);
});

describe('vendor review API compatibility', () => {
  test('keeps the legacy overall approval payload and response fields', async () => {
    const headers = authenticateRequest();
    db.query.mockResolvedValueOnce({ rows: [{ user_id: 20 }] }).mockResolvedValue({ rows: [] });
    db.pool.connect.mockResolvedValue(db.__mockClient);
    db.__mockClient.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ shop_id: 1, verification_status: 'pending' }] })
      .mockResolvedValueOnce({ rows: [{ approved_images: 1, approved_proofs: 1, rejected_count: 0, pending_count: 0 }] })
      .mockResolvedValueOnce({ rows: [{ user_id: 20, verification_status: 'approved' }] })
      .mockResolvedValueOnce({ rows: [] });

    const response = await request(app)
      .put('/api/admin/vendors/20/verification')
      .set(headers)
      .send({ verification_status: 'approved', admin_comments: 'Legacy payload' });

    expect(response.statusCode).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.verification_status).toBe('approved');
    expect(response.body.data.previous_status).toBeUndefined();
    expect(db.query.mock.calls.some(([sql, args]) => sql.includes('INSERT INTO notifications') && args[3] === 'shop_verification')).toBe(true);
  });

  test('accepts partially_approved through the existing overall-status endpoint', async () => {
    const headers = authenticateRequest();
    db.query.mockResolvedValueOnce({ rows: [{ user_id: 20 }] }).mockResolvedValue({ rows: [] });
    db.pool.connect.mockResolvedValue(db.__mockClient);
    db.__mockClient.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ shop_id: 1, verification_status: 'pending' }] })
      .mockResolvedValueOnce({ rows: [{ approved_images: 1, approved_proofs: 1, rejected_count: 0, pending_count: 1 }] })
      .mockResolvedValueOnce({ rows: [{ user_id: 20, verification_status: 'partially_approved' }] })
      .mockResolvedValueOnce({ rows: [] });

    const response = await request(app)
      .put('/api/admin/vendors/20/verification')
      .set(headers)
      .send({ status: 'partially_approved' });

    expect(response.statusCode).toBe(200);
    expect(response.body.data.verification_status).toBe('partially_approved');
  });

  test.each([[0, 0], [0, 1], [1, 0]])('blocks approval with %i images and %i proofs', async (images, proofs) => {
    const headers = authenticateRequest();
    db.query.mockResolvedValueOnce({ rows: [{ user_id: 20 }] });
    db.__mockClient.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ shop_id: 1, verification_status: 'pending' }] })
      .mockResolvedValueOnce({ rows: [{ approved_images: images, approved_proofs: proofs, rejected_count: 0, pending_count: 0 }] });
    const response = await request(app).put('/api/admin/vendors/20/verification')
      .set(headers).send({ status: 'approved' });
    expect(response.statusCode).toBe(400);
    expect(response.body.message).toContain('approved shop image');
    expect(db.__mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(db.__mockClient.query.mock.calls.some(([sql]) => sql.includes('UPDATE vendor_shop_details'))).toBe(false);
  });

  test('keeps item-review response shape and leaves final shop review to the admin', async () => {
    const headers = authenticateRequest();
    db.pool.connect.mockResolvedValue(db.__mockClient);
    db.__mockClient.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ vendor_id: 20 }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const response = await request(app)
      .put('/api/admin/documents/44/verification')
      .set(headers)
      .send({ status: 'rejected', admin_comments: 'Please replace this image' });

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      success: true,
      message: 'Document rejected successfully.',
    });
    expect(db.__mockClient.query.mock.calls[2][0]).toContain('UPDATE vendor_documents');
    expect(db.__mockClient.query.mock.calls[3][0]).toBe('COMMIT');
    expect(db.__mockClient.query.mock.calls.some(([sql]) => sql.includes('UPDATE vendor_shop_details'))).toBe(false);
    expect(db.query.mock.calls.some(([sql, args]) => sql.includes('INSERT INTO notifications') && args[3] === 'document_verification')).toBe(true);
  });

  test('rejects invalid item status before opening a database transaction', async () => {
    const headers = authenticateRequest();
    const response = await request(app)
      .put('/api/admin/documents/44/verification')
      .set(headers)
      .send({ status: 'partially_approved' });

    expect(response.statusCode).toBe(400);
    expect(db.pool.connect).not.toHaveBeenCalled();
  });
});
