const request = require('supertest');
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../config/database');
const { verifyToken } = require('../middleware/auth');

const app = express();
app.get('/protected', verifyToken, (req, res) => res.json({ user: req.user }));
const token = (extra = {}) => jwt.sign(
  { userId: 10, userType: 'CUSTOMER', deviceId: 'device', ...extra },
  process.env.JWT_SECRET, { expiresIn: '1h' }
);
const account = (extra = {}) => ({
  status: 'active', user_type: 'CUSTOMER', session_version: 0, device_id: 'device', ...extra
});
const call = (jwtToken) => request(app).get('/protected').set('Authorization', 'Bearer ' + jwtToken);

beforeEach(() => db.query.mockReset());

test.each(['inactive', 'suspended', null])('rejects an account with status %s', async (status) => {
  db.query.mockResolvedValueOnce({ rows: [account({ status })] });
  const res = await call(token());
  expect(res.statusCode).toBe(401);
  expect(res.body.code).toBe('ACCOUNT_INACTIVE');
});

test('rejects a deleted account', async () => {
  db.query.mockResolvedValueOnce({ rows: [] });
  expect((await call(token())).statusCode).toBe(401);
});

test('an old token stays invalid after reactivation', async () => {
  db.query.mockResolvedValueOnce({ rows: [account({ session_version: 1 })] });
  const res = await call(token());
  expect(res.statusCode).toBe(401);
  expect(res.body.code).toBe('SESSION_EXPIRED');
});

test('allows a fresh token after reactivation', async () => {
  db.query.mockResolvedValueOnce({ rows: [account({ session_version: 1 })] });
  expect((await call(token({ sessionVersion: 1 }))).statusCode).toBe(200);
});

test('rejects a role changed in the database', async () => {
  db.query.mockResolvedValueOnce({ rows: [account({ user_type: 'VENDOR' })] });
  expect((await call(token())).statusCode).toBe(401);
});

test('fails closed when the database is unavailable', async () => {
  db.query.mockRejectedValueOnce(new Error('database unavailable'));
  expect((await call(token())).statusCode).toBe(500);
});
