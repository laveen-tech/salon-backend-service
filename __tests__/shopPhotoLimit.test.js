const db = require('../config/database');
const vendor = require('../controllers/vendorController');
const admin = require('../controllers/adminController');

const endpointCases = [
  ['vendor', vendor.uploadShopGalleryImages],
  ['admin', admin.uploadShopGalleryImages],
];

describe.each(endpointCases)('%s gallery limit', (_, handlers) => {
  test('allows the fifth photo and commits it as pending', async () => {
    const client = db.__mockClient;
    client.query.mockReset();
    db.pool.connect.mockResolvedValue(client);
    client.query.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ shop_id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ count: '4' }] })
      .mockResolvedValueOnce({ rows: [{ document_id: 5, verification_status: 'pending' }] })
      .mockResolvedValueOnce({ rows: [{ verification_status: 'pending' }] })
      .mockResolvedValueOnce({ rows: [] });
    const req = { user: { userId: 20 }, params: { id: 20 }, body: {}, files: [{ filename: 'photo.jpg' }] };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await handlers[1](req, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    expect(client.query).toHaveBeenCalledWith('COMMIT');
  });
  test.each([5, 8])('rejects another photo when %i photos already exist', async count => {
    const client = db.__mockClient;
    client.query.mockReset();
    db.pool.connect.mockResolvedValue(client);
    client.query.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ shop_id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ count: String(count) }] })
      .mockResolvedValueOnce({ rows: [] });
    const req = { user: { userId: 20 }, params: { id: 20 }, body: {}, files: [{ filename: 'photo.jpg' }] };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await handlers[1](req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Maximum 5') }));
    expect(client.query.mock.calls[2][0]).toContain("'shop_profile_image', 'shop_gallery_image'");
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(client.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO vendor_documents'))).toBe(false);
  });
});
