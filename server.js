const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
require('dotenv').config();
const { usesSupabase } = require('./services/shopImageStorage');

const db = require('./config/database');
const { randomUUID } = require('node:crypto');
const app = express();
let draining = false;

// Keep driver details out of error responses, including controller-level catches.
app.use((req, res, next) => {
  const send = res.json.bind(res);
  res.json = body => {
    if (res.statusCode >= 500) {
      const requestId = randomUUID();
      console.error('API failure', requestId, req.method, req.route?.path, res.statusCode);
      return send({ success: false, request_id: requestId,
        message: res.statusCode === 503 ? 'Service temporarily unavailable.' : 'Internal server error.' });
    }
    return send(body);
  };
  next();
});

app.get('/ready', async (req, res) => {
  try {
    if (draining) return res.status(503).json({ success: false });
    await db.query({ text: 'SELECT 1', query_timeout: 2000 });
    res.json({ success: true });
  } catch {
    res.status(503).json({ success: false });
  }
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(morgan('dev'));

// Serve static files (uploaded images)
app.use('/uploads', express.static('uploads'));

// Import Routes
const authRoutes = require('./routes/authRoutes');
const vendorRoutes = require('./routes/vendorRoute');
const adminRoutes = require('./routes/adminRoutes');
const customerRoutes = require('./routes/customerRoutes');
// const vendorRoutes = require('./routes/app/apiVendorRoutes');

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/customer', customerRoutes);
app.use('/api/vendor', vendorRoutes);

// Health check
app.get('/health', (req, res) => {
  res.json({
    success: true,
    message: 'Server is running',
    timestamp: new Date().toISOString()
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: 'Route not found'
  });
});

// Error handler
app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal server error',
    error: process.env.NODE_ENV === 'development' ? err : {}
  });
});

const PORT = process.env.PORT || 3000;

if (require.main === module) {
  const server = app.listen(PORT, () => {
    console.log('Server listening', PORT, usesSupabase() ? 'supabase' : 'disk');
  });
  const shutdown = () => {
    if (draining) return;
    draining = true;
    setTimeout(() => process.exit(1), 25000).unref();
    server.close(async () => {
      try {
        await db.pool.end();
      } catch (err) {
        console.error('Pool shutdown failed', err.code);
        process.exitCode = 1;
      }
    });
    server.closeIdleConnections?.();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
module.exports = app;
