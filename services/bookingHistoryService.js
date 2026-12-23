const { findCustomerBookings, findVendorBookings } = require('../repositories/bookingHistoryRepository');

async function loadCustomerBookings(customerId, { status, page, limit }) {
  const { rows, total } = await findCustomerBookings(customerId, { status, page, limit });
  return {
    bookings: rows,
    pagination: {
      total,
      page: parseInt(page, 10),
      limit: parseInt(limit, 10),
      totalPages: Math.ceil(total / limit)
    }
  };
}

async function loadVendorBookings(vendorId, { status, date_from, date_to, booking_date, page, limit }) {
  const { rows, total } = await findVendorBookings(vendorId, { status, date_from, date_to, booking_date, page, limit });
  return {
    bookings: rows,
    pagination: {
      total,
      page: parseInt(page),
      limit: parseInt(limit),
      totalPages: Math.ceil(total / limit)
    }
  };
}

module.exports = { loadCustomerBookings, loadVendorBookings };
