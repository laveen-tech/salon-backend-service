const { Pool, types } = require('pg');
// SQL DATE is a calendar date. Preserve it as YYYY-MM-DD instead of
// serializing local midnight to a UTC timestamp on the previous day.
types.setTypeParser(1082, value => value);
require('dotenv').config();
process.env.TZ = 'Asia/Kolkata';

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || 'booking_db',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'MySecurePass@123',
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
  // Date/time columns without timezone are salon wall-clock values in IST.
  // Setting the session zone keeps CURRENT_DATE/TIME and timestamp writes
  // consistent without changing the existing database column types.
  options: '-c timezone=Asia/Kolkata',
});

// Test database connection
pool.on('connect', () => {
  console.log('✅ Database connected successfully');
});

pool.on('error', (err) => {
  console.error('❌ Unexpected database error:', err);
  // pg removes the failed idle connection and replaces it on demand.
});

module.exports = {
  query: (text, params) => pool.query(text, params),
  pool
};
