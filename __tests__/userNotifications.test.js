const db = require('../config/database');
const admin = require('../config/firebase');
const { notifyUser } = require('../services/userNotificationService');
const { updateDocumentVerification } = require('../controllers/adminController');

beforeEach(() => {
  db.query.mockReset();
  db.__mockClient.query.mockReset();
});

test('stores history without a push token', async () => {
  db.query.mockResolvedValue({ rows: [] });
  const send = jest.fn();
  jest.spyOn(admin, 'messaging').mockReturnValue({ send });
  await notifyUser({ userId: 5, title: 'Approved', message: 'Done', type: 'shop_verification' });
  expect(db.query.mock.calls[0][1]).toEqual([5, 'Approved', 'Done', 'shop_verification']);
  expect(send).not.toHaveBeenCalled();
  jest.restoreAllMocks();
});

test('push is attempted even when history insert fails', async () => {
  db.query.mockRejectedValueOnce(new Error('insert failed'))
    .mockResolvedValueOnce({ rows: [{ fcm_token: 'test-token' }] });
  const send = jest.fn().mockResolvedValue('message-id');
  jest.spyOn(admin, 'messaging').mockReturnValue({ send });
  await notifyUser({ userId: 5, title: 'Cancelled', message: 'Done', type: 'booking_cancelled', data: { booking_id: 42 } });
  expect(send).toHaveBeenCalledWith(expect.objectContaining({
    token: 'test-token', data: expect.objectContaining({ booking_id: '42', type: 'booking_cancelled' })
  }));
  jest.restoreAllMocks();
});

test('push failure does not reject the operation', async () => {
  db.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ fcm_token: 'test-token' }] });
  jest.spyOn(admin, 'messaging').mockReturnValue({ send: jest.fn().mockRejectedValue(new Error('push failed')) });
  await expect(notifyUser({ userId: 5, title: 'Approved', message: 'Done', type: 'shop_verification' })).resolves.toBeUndefined();
  jest.restoreAllMocks();
});

test.each([
  ['pending', 'approved', true],
  ['pending', 'rejected', true],
  ['approved', 'approved', false],
  ['approved', 'pending', false],
])('document %s to %s sends notification = %s', async (previous, status, shouldNotify) => {
  const client = db.__mockClient;
  db.pool.connect.mockResolvedValue(client);
  client.query.mockImplementation(async sql => sql.includes('SELECT vendor_id')
    ? { rows: [{ vendor_id: 5, document_type: 'shop_gallery_image', verification_status: previous }] }
    : { rows: [] });
  db.query.mockResolvedValue({ rows: [] });
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await updateDocumentVerification({ params: { documentId: 10 }, body: { status, admin_comments: 'Review reason' } }, res);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  expect(db.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO notifications'))).toBe(shouldNotify);
  expect(client.release).toHaveBeenCalled();
});
