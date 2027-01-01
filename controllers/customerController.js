const db = require('../config/database');
const { getISTBookingStart } = require('../config/istDateTime');
const { listCustomerCategories, listServicesByCategory } = require('../repositories/serviceCatalogueRepository');
const { loadNotifications } = require('../services/notificationQueryService');
const { loadCustomerBookings } = require('../services/bookingHistoryService');
const { loadCustomerShopDetails, loadCustomerShops } = require('../services/customerShopService');
const { notifyUser } = require('../services/userNotificationService');
const admin = require('../config/firebase');
function normalizeTime(t) {
  if (!t) return t;
  const parts = t.split(':');
  if (parts.length === 2) return `${parts[0]}:${parts[1]}:00`;
  return t;
}
function getOccupiedSlots(startTime, durationMinutes, intervalMinutes = 30) {
  const slots = [];
  const parts = startTime.split(':').map(Number);
  let totalMins = parts[0] * 60 + parts[1]; // ignore seconds
  const endMins = totalMins + Math.max(durationMinutes, intervalMinutes);
  while (totalMins < endMins) {
    const h = Math.floor(totalMins / 60).toString().padStart(2, '0');
    const m = (totalMins % 60).toString().padStart(2, '0');
    slots.push(`${h}:${m}`);
    totalMins += intervalMinutes;
  }
  return slots;
}
// ============================================
// CUSTOMER DASHBOARD
// ============================================

const getDashboardStats = async (req, res) => {
  try {
    const customerId = req.user.userId;

    // Get total bookings
    const bookingsStats = await db.query(
        `SELECT 
        COUNT(*) as total_bookings,
        SUM(CASE WHEN booking_status = 'completed' THEN 1 ELSE 0 END) as completed_bookings,
        SUM(CASE WHEN booking_status = 'confirmed' THEN 1 ELSE 0 END) as upcoming_bookings,
        SUM(CASE WHEN booking_status = 'cancelled' THEN 1 ELSE 0 END) as cancelled_bookings
      FROM bookings
      WHERE user_id = $1 AND status = 'active'`,
        [customerId]
    );

    // Get upcoming bookings
    const upcomingBookings = await db.query(
        `SELECT 
        b.booking_id,
        b.booking_date,
        b.booking_time,
        b.total_amount,
        b.booking_status,
        vsd.shop_name,
        vsd.shop_address,
        vsd.city
      FROM bookings b
      INNER JOIN vendor_shop_details vsd ON b.vendor_id = vsd.user_id
      WHERE b.user_id = $1 
        AND b.booking_status = 'confirmed'
        AND b.booking_date >= CURRENT_DATE
        AND b.status = 'active'
      ORDER BY b.booking_date ASC
      LIMIT 5`,
        [customerId]
    );

    // Get favorite vendors (most booked)
    const favoriteVendors = await db.query(
        `SELECT 
        b.vendor_id,
        vsd.shop_name,
        vsd.city,
        vm.average_rating,
        vm.total_reviews,
        COUNT(b.booking_id) as booking_count
      FROM bookings b
      INNER JOIN vendor_shop_details vsd ON b.vendor_id = vsd.user_id
      LEFT JOIN vendor_metrics vm ON b.vendor_id = vm.vendor_id
      WHERE b.user_id = $1 AND b.status = 'active'
      GROUP BY b.vendor_id, vsd.shop_name, vsd.city, vm.average_rating, vm.total_reviews
      ORDER BY booking_count DESC
      LIMIT 5`,
        [customerId]
    );

    const stats = bookingsStats.rows[0];

    res.json({
      success: true,
      message: "Loaded",
      data: {
        total_bookings: parseInt(stats.total_bookings) || 0,
        completed_bookings: parseInt(stats.completed_bookings) || 0,
        upcoming_bookings: parseInt(stats.upcoming_bookings) || 0,
        cancelled_bookings: parseInt(stats.cancelled_bookings) || 0,
        upcoming_appointments: upcomingBookings.rows,
        favorite_vendors: favoriteVendors.rows
      }
    });

  } catch (error) {
    console.error('Get customer dashboard stats error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching dashboard statistics.',
      error: error.message
    });
  }
};

// ============================================
// SHOP DISCOVERY
// ============================================

// Get all shops with filters and search
const getAllShops = async (req, res) => {
  try {
    const {
      city, search, category, sort_by = 'rating',
      page = 1, limit = 10,
      latitude, longitude, open_now
    } = req.query;

    if (open_now !== undefined && !['true', 'false'].includes(open_now)) {
      return res.status(400).json({ success: false, message: 'open_now must be true or false.' });
    }

    const data = await loadCustomerShops({
      city, search, category, sort_by, page, limit, latitude, longitude,
      openNow: open_now === 'true'
    });

    res.json({
      success: true,
      message: "Loaded",
      data
    });

  } catch (error) {
    console.error('Get all shops error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching shops.',
      error: error.message
    });
  }
};

// Get shop details by ID
const getShopDetails = async (req, res) => {
  try {
    const { shopId } = req.params;

    const data = await loadCustomerShopDetails(shopId);
    if (!data) {
      return res.status(404).json({
        success: false,
        message: 'Shop not found or not available.'
      });
    }

    res.json({
      success: true,
      message: "Loaded",
      data
    });

  } catch (error) {
    console.error('Get shop details error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching shop details.',
      error: error.message
    });
  }
};

// Get available time slots for booking
const { getAvailableSlots: _getSlots, reservationError } = require('../services/slotService');

const getAvailableSlots = async (req, res) => {
  try {
    const { shopId } = req.params;
    const { date }   = req.query;

    if (!date) {
      return res.status(400).json({
        success: false,
        message: 'date query param is required (YYYY-MM-DD)',
      });
    }

    const result = await _getSlots(shopId, date);
    if (result.error) {
      return res.status(404).json({ success: false, message: result.error });
    }

    if (result.isClosed) {
      return res.json({
        success: true,
        message: 'Loaded',
        data: {
          is_closed:       true,
          date,
          open_time:       result.openTime,
          close_time:      result.closeTime,
          reason:          result.reason,
          available_slots: [],
        },
      });
    }

    return res.json({
      success: true,
      message: 'Loaded',
      data: {
        is_closed:         false,
        date,
        open_time:         result.openTime,
        close_time:        result.closeTime,
        break_start_time:  result.breakStartTime,
        break_end_time:    result.breakEndTime,
        total_seats:       result.totalSeats,
        available_slots:   result.slots,   // full grid — no filtering
      },
    });

  } catch (error) {
    console.error('getAvailableSlots error:', error);
    return res.status(500).json({
      success: false,
      message: 'Error fetching available slots.',
      error: error.message,
    });
  }
};

// ============================================
// BOOKING MANAGEMENT
// ============================================

const createBooking = async (req, res) => {
  let client;
  try {
    client = await db.pool.connect();
  } catch {
    return res.status(503).json({ success: false, message: 'Service temporarily unavailable.' });
  }
  try {
    const customerId = req.user.userId;
    const {
      vendor_id,
      booking_date,
      booking_time,
      time_slot,
      services,
      service_ids,
      notes,
      payment_method,
    } = req.body;

    // ── FIX 1: Safe integer parsing for vendor_id ──────────────────────────
    // parseInt(undefined) → NaN → "invalid input syntax for type integer"
    // Use Number() with fallback so we get a clear 400 instead of a 500.
    const vendorIdInt = Number(vendor_id);
    if (!vendor_id || isNaN(vendorIdInt) || vendorIdInt <= 0) {
      return res.status(400).json({
        success: false,
        message: `vendor_id is required and must be a positive integer. Received: ${JSON.stringify(vendor_id)}`,
      });
    }

    const submittedTime = time_slot || booking_time;
    const timeSlot = typeof submittedTime === 'string' ? normalizeTime(submittedTime) : null;

    // ── FIX 2: Flexible service_id extraction ─────────────────────────────
    // Flutter may send:
    //   a) services: [{vendor_service_id: "5"}]   ← normal path
    //   b) service_ids: [5, 6]                    ← alternate path
    //   c) services: ["[Instance of ...]"]        ← broken (should never reach prod)
    let serviceIdsList = [];

    if (service_ids && Array.isArray(service_ids) && service_ids.length > 0) {
      serviceIdsList = service_ids
          .map(id => Number(id))
          .filter(id => !isNaN(id) && id > 0);
    } else if (services && Array.isArray(services) && services.length > 0) {
      serviceIdsList = services
          .map(s => {
            // Extract from {vendor_service_id: "5"} or {service_id: 5} or plain number
            if (typeof s === 'object' && s !== null) {
              return Number(s.vendor_service_id ?? s.service_id ?? 0);
            }
            return Number(s);
          })
          .filter(id => !isNaN(id) && id > 0);
    }

    if (!booking_date || !timeSlot || serviceIdsList.length === 0) {
      return res.status(400).json({
        success: false,
        message: `booking_date, booking_time, and at least one valid service are required. ` +
            `Received: date=${booking_date}, time=${timeSlot}, services=${JSON.stringify(req.body.services)}`,
      });
    }

    // ── Rest of the existing createBooking logic continues unchanged ───────
    const bookingStart = getISTBookingStart(booking_date, timeSlot);
    if (bookingStart === null || bookingStart <= Date.now()) {
      return res.status(400).json({ success: false, message: 'Choose a valid future appointment time (IST).' });
    }
    await client.query('BEGIN');

    const vendorCheck = await client.query(
        `SELECT user_id FROM users WHERE user_id = $1 AND user_type = 'VENDOR' AND status = 'active'`,
        [vendorIdInt]
    );
    if (!vendorCheck.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Vendor not found or not available.' });
    }

    const shopDetails = await client.query(
        `SELECT no_of_seats, shop_id FROM vendor_shop_details WHERE user_id = $1 AND status = 'active' AND verification_status IN ('approved', 'partially_approved')`,
        [vendorIdInt]
    );
    if (!shopDetails.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Vendor shop details not found.' });
    }

    let totalPrice = 0;
    let totalDuration = 0;
    const serviceDetails = [];

    for (const serviceId of serviceIdsList) {
      const serviceRow = await client.query(
          `SELECT vs.vendor_service_id, vs.service_id, vs.price, sm.service_name,
                COALESCE(vs.duration_minutes, sm.default_duration_minutes, 30) AS default_duration_minutes
         FROM vendor_services vs
         JOIN services_master sm ON sm.service_id = vs.service_id
         WHERE (vs.vendor_service_id = $1 OR vs.service_id = $1)
           AND vs.vendor_id = $2
           AND vs.status = 'active' AND vs.is_available = true
           AND sm.status = 'active' AND sm.is_available = true
         LIMIT 1`,
          [serviceId, vendorIdInt]
      );
      if (!serviceRow.rows.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: `Service ${serviceId} not found for vendor ${vendorIdInt}`,
        });
      }
      const service = serviceRow.rows[0];
      totalPrice    += Number(service.price);
      totalDuration += Number(service.default_duration_minutes || 30);
      serviceDetails.push(service);
    }

    const timingError = await reservationError(client, vendorIdInt, booking_date, timeSlot, totalDuration);
    if (timingError) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: timingError });
    }

    // Insert booking
    const bookingResult = await client.query(
        `INSERT INTO bookings (
        user_id, vendor_id, booking_date, booking_time, total_amount,
        booking_status, payment_method, payment_status, customer_notes,
        created_at, updated_at, status
      ) VALUES ($1, $2, $3, $4, $5, 'pending', $6, 'pending', $7, NOW(), NOW(), 'active')
      RETURNING booking_id`,
        [customerId, vendorIdInt, booking_date, timeSlot, totalPrice,
          payment_method || 'cash', notes ? [notes] : []]
    );

    const bookingId = bookingResult.rows[0].booking_id;
    let currentStartTime = timeSlot;

    for (const service of serviceDetails) {
      const [hours, minutes] = currentStartTime.split(':').map(Number);
      const startMins = hours * 60 + minutes;
      const endMins   = startMins + Number(service.default_duration_minutes || 30);
      const endTime   = `${String(Math.floor(endMins / 60)).padStart(2,'0')}:${String(endMins % 60).padStart(2,'0')}:00`;

      await client.query(
          `INSERT INTO booking_services (
          booking_id, service_id, service_name, service_price,
          start_time, end_time, duration_minutes, created_at, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), 'active')`,
          [bookingId, service.service_id, service.service_name, service.price,
            currentStartTime, endTime, service.default_duration_minutes]
      );
      currentStartTime = endTime;
    }

    // Fetch full booking for response
    const bookingData = await client.query(
        `SELECT 
        b.booking_id, b.user_id AS customer_id, b.vendor_id, vsd.shop_id,
        TO_CHAR(b.booking_date, 'YYYY-MM-DD') AS booking_date,
        b.booking_time AS time_slot, b.booking_status AS status,
        b.payment_status, b.payment_method,
        CAST(b.total_amount AS DECIMAL(10,2)) AS total_price,
        $1::INTEGER AS total_duration,
        cp.name AS customer_name,
        vsd.shop_name,
        TO_CHAR((b.created_at AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
       FROM bookings b
       JOIN vendor_shop_details vsd ON vsd.user_id = b.vendor_id
       JOIN users cu ON cu.user_id = b.user_id
       LEFT JOIN user_profiles cp ON cp.user_id = cu.user_id AND cp.is_current = true
       WHERE b.booking_id = $2`,
        [totalDuration, bookingId]
    );

    const response = {
      success: true,
      message: 'Booking created successfully.',
      data: {
        ...bookingData.rows[0],
        services: serviceDetails.map(s => ({
          service_id:   s.service_id,
          service_name: s.service_name,
          price:        Number(s.price),
          duration:     Number(s.default_duration_minutes),
        })),
      },
    };
    await client.query('COMMIT');

    // 🔔 Notify vendor — fire-and-forget so the customer response isn't delayed
    _notifyVendorNewBooking({
      vendorId:       vendorIdInt,
      bookingId,
      customerId,
      serviceDetails,
      timeSlot,
      bookingDate:    booking_date,
    });

    return res.status(201).json(response);

  } catch (error) {
    await client.query('ROLLBACK');
    console.error('createBooking error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  } finally {
    client.release();
  }
};
// Get customer bookings
const getMyBookings = async (req, res) => {
  try {
    const customerId = req.user.userId;
    const { status, page = 1, limit = 100 } = req.query;
    const data = await loadCustomerBookings(customerId, { status, page, limit });

    return res.json({
      success: true,
      message: data.bookings.length > 0
          ? 'Bookings loaded successfully'
          : 'No bookings found',
      data
    });

  } catch (error) {
    console.error('❌ Get bookings error:', error);
    console.error('Error details:', error.message);
    console.error('Stack:', error.stack);

    return res.status(500).json({
      success: false,
      message: 'Error fetching bookings.',
      error: error.message,
    });
  }
};

// Get booking details
const getBookingDetails = async (req, res) => {
  try {
    const customerId = req.user.userId;
    const { bookingId } = req.params;
    const booking = await db.query(
        `SELECT 
        b.*,
        vsd.shop_name,
        vsd.shop_address,
        vsd.city,
        vsd.state,
        vsd.latitude,
        vsd.longitude,
        CASE WHEN b.booking_status = 'confirmed' AND u.status = 'active'
             THEN u.phone_number END AS vendor_phone,
        (SELECT document_url FROM vendor_documents
         WHERE vendor_id = b.vendor_id
           AND document_type = 'shop_profile_image'
           AND status = 'active'
           AND verification_status = 'approved'
         LIMIT 1) as shop_image
      FROM bookings b
      INNER JOIN vendor_shop_details vsd ON b.vendor_id = vsd.user_id
      LEFT JOIN users u ON b.vendor_id = u.user_id
      WHERE b.booking_id = $1 AND b.user_id = $2 AND b.status = 'active'`,
        [bookingId, customerId]
    );

    if (booking.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Booking not found.'
      });
    }

    // Get booking services
    const services = await db.query(
        `SELECT * FROM booking_services 
       WHERE booking_id = $1 AND status = 'active'
       ORDER BY created_at`,
        [bookingId]
    );

    res.json({
      success: true,
      message: "Loaded",
      data: {
        ...booking.rows[0],
        vendor_phone: booking.rows[0].booking_status === 'confirmed'
          ? booking.rows[0].vendor_phone : null,
        services: services.rows
      }
    });

  } catch (error) {
    console.error('Get booking details error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching booking details.',
      error: error.message
    });
  }
};

// Cancel booking
const cancelBooking = async (req, res) => {
  try {
    const customerId = req.user.userId;
    const { bookingId } = req.params;
    const { cancellation_reason } = req.body;

    if (!cancellation_reason) {
      return res.status(400).json({
        success: false,
        message: 'Cancellation reason is required.'
      });
    }

    // Check if booking exists and belongs to customer
    const booking = await db.query(
        `SELECT booking_id, vendor_id, booking_status, booking_date 
       FROM bookings 
       WHERE booking_id = $1 AND user_id = $2 AND status = 'active'`,
        [bookingId, customerId]
    );

    if (booking.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Booking not found.'
      });
    }

    if (booking.rows[0].booking_status === 'cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Booking is already cancelled.'
      });
    }

    if (booking.rows[0].booking_status === 'completed') {
      return res.status(400).json({
        success: false,
        message: 'Cannot cancel completed booking.'
      });
    }

    // Update booking
    const cancelled = await db.query(
        `UPDATE bookings 
       SET booking_status = 'cancelled',
           cancellation_reason = $1,
           cancelled_by = 'customer',
           updated_at = NOW()
       WHERE booking_id = $2 AND user_id = $3 AND status = 'active'
         AND booking_status = $4
         AND booking_status IN ('pending', 'confirmed')
       RETURNING booking_id`,
        [cancellation_reason, bookingId, customerId, booking.rows[0].booking_status]
    );
    if (!cancelled.rows.length) {
      return res.status(400).json({ success: false, message: 'Booking status changed. Please refresh and try again.' });
    }

    // Update vendor metrics
    await db.query(
        `UPDATE vendor_metrics 
       SET cancelled_bookings = COALESCE(cancelled_bookings, 0) + 1,
           updated_at = NOW()
       WHERE vendor_id = $1`,
        [booking.rows[0].vendor_id]
    );

    await notifyUser({
      userId: booking.rows[0].vendor_id,
      title: 'Booking cancelled',
      message: 'A customer cancelled booking #' + bookingId + '.',
      type: 'booking_cancelled',
      data: { booking_id: bookingId },
    });

    res.json({
      success: true,
      message: "Loaded",
      message: 'Booking cancelled successfully.'
    });

  } catch (error) {
    console.error('Cancel booking error:', error);
    res.status(500).json({
      success: false,
      message: 'Error cancelling booking.',
      error: error.message
    });
  }
};

// ============================================
// REVIEWS
// ============================================

// Add review
// Add review — POST /customer/reviews
const addReview = async (req, res) => {
  try {
    const customerId = req.user.userId;
    const { booking_id, rating, review_text } = req.body;

    if (!booking_id || !rating) {
      return res.status(400).json({
        success: false,
        message: 'Booking ID and rating are required.'
      });
    }

    if (rating < 1 || rating > 5) {
      return res.status(400).json({
        success: false,
        message: 'Rating must be between 1 and 5.'
      });
    }

    // Check booking exists, belongs to customer, and is completed
    const booking = await db.query(
        `SELECT vendor_id, booking_status 
       FROM bookings 
       WHERE booking_id = $1 AND user_id = $2 AND status = 'active'`,
        [booking_id, customerId]
    );

    if (booking.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Booking not found.'
      });
    }

    if (booking.rows[0].booking_status !== 'completed') {
      return res.status(400).json({
        success: false,
        message: 'Can only review completed bookings.'
      });
    }

    // Check if already reviewed
    const existingReview = await db.query(
        `SELECT review_id FROM reviews 
       WHERE booking_id = $1 AND status = 'active'`,
        [booking_id]
    );

    if (existingReview.rows.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'You have already reviewed this booking.'
      });
    }

    const vendorId = booking.rows[0].vendor_id;

    // Insert review — use user_id not customer_id
    const result = await db.query(
        `INSERT INTO reviews (
        booking_id, user_id, vendor_id, rating, review_text, status, created_at
      ) VALUES ($1, $2, $3, $4, $5, 'active', NOW())
      RETURNING review_id`,
        [booking_id, customerId, vendorId, rating, review_text || null]
    );

    // Update vendor average rating
    const metrics = await db.query(
        `SELECT average_rating, total_reviews 
       FROM vendor_metrics WHERE vendor_id = $1`,
        [vendorId]
    );

    const currentRating = parseFloat(metrics.rows[0]?.average_rating || 0);
    const currentReviews = parseInt(metrics.rows[0]?.total_reviews || 0);
    const newAverage = ((currentRating * currentReviews) + rating) / (currentReviews + 1);

    await db.query(
        `UPDATE vendor_metrics 
       SET average_rating = $1, total_reviews = total_reviews + 1, updated_at = NOW()
       WHERE vendor_id = $2`,
        [newAverage, vendorId]
    );

    res.status(201).json({
      success: true,
      message: 'Review submitted successfully.',
      data: { review_id: result.rows[0].review_id }
    });

  } catch (error) {
    console.error('Add review error:', error);
    res.status(500).json({
      success: false,
      message: 'Error submitting review.',
      error: error.message
    });
  }
};

// ============================================
// CATEGORIES & SERVICES
// ============================================

// Get all categories
const getAllCategories = async (req, res) => {
  try {
    const result = await listCustomerCategories();

    res.json({
      success: true,
      message:"Hello",
      data: result.rows
    });

  } catch (error) {
    console.error('Get categories error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching categories.',
      error: error.message
    });
  }
};

// Get services by category
const getServicesByCategory = async (req, res) => {
  try {
    const { category } = req.params;

    const result = await listServicesByCategory(category);

    res.json({
      success: true,
      message:"Hello",
      data: result.rows
    });

  } catch (error) {
    console.error('Get services error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching services.',
      error: error.message
    });
  }
};

// ============================================
// NOTIFICATIONS
// ============================================

// Get notifications
const getNotifications = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { page = 1, limit = 20 } = req.query;
    const data = await loadNotifications(userId, page, limit);

    res.json({
      success: true,
      message: "Loaded",
      data
    });

  } catch (error) {
    console.error('Get notifications error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching notifications.',
      error: error.message
    });
  }
};

// Mark notification as read
const markNotificationRead = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { notificationId } = req.params;

    await db.query(
        `UPDATE notifications 
       SET is_read = true
       WHERE notification_id = $1 AND user_id = $2`,
        [notificationId, userId]
    );

    res.json({
      success: true,
      message: "Loaded",
      message: 'Notification marked as read.'
    });

  } catch (error) {
    console.error('Mark notification read error:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating notification.',
      error: error.message
    });
  }
};

// Mark all notifications as read
const markAllNotificationsRead = async (req, res) => {
  try {
    const userId = req.user.userId;

    await db.query(
        `UPDATE notifications 
       SET is_read = true
       WHERE user_id = $1 AND is_read = false`,
        [userId]
    );

    res.json({
      success: true,
      message: "Loaded",
      message: 'All notifications marked as read.'
    });

  } catch (error) {
    console.error('Mark all notifications read error:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating notifications.',
      error: error.message
    });
  }
};

// Update FCM token
const updateFCMToken = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { fcm_token, device_id } = req.body;

    if (!fcm_token) {
      return res.status(400).json({
        success: false,
        message: 'FCM token is required.'
      });
    }

    await db.query(
        `UPDATE user_profiles 
       SET fcm_token = $1, device_id = $2, updated_at = NOW()
       WHERE user_id = $3 AND is_current = true`,
        [fcm_token, device_id, userId]
    );

    res.json({
      success: true,
      message: "Loaded",
      message: 'FCM token updated successfully.'
    });

  } catch (error) {
    console.error('Update FCM token error:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating FCM token.',
      error: error.message
    });
  }
};

const _notifyVendorNewBooking = async ({
                                         vendorId,
                                         bookingId,
                                         customerId,
                                         serviceDetails = [],
                                         timeSlot,
                                         bookingDate,
                                       }) => {
  try {
    // ── 1. Resolve vendor FCM token ──────────────────────────────────────
    const vendorRow = await db.query(
        `SELECT up.fcm_token
       FROM user_profiles up
       WHERE up.user_id = $1 AND up.is_current = true`,
        [vendorId]
    );
    if (!vendorRow.rows.length) {
      console.log(`ℹ️ B05: No profile found for vendor ${vendorId}`);
      return;
    }
    const vendorFcmToken = vendorRow.rows[0].fcm_token;

    // ── 2. Resolve customer name ─────────────────────────────────────────
    const customerRow = await db.query(
        `SELECT up.name
       FROM user_profiles up
       JOIN users u ON u.user_id = up.user_id
       WHERE up.user_id = $1 AND up.is_current = true`,
        [customerId]
    );
    const customerName = customerRow.rows[0]?.name || 'A customer';

    // ── 3. Build notification strings ────────────────────────────────────
    // serviceDetails is an array of objects — pick service_name or name
    const serviceNames = serviceDetails
        .map(s => s.service_name || s.name || '')
        .filter(Boolean)
        .join(', ');

    const shortTime  = timeSlot ? String(timeSlot).substring(0, 5) : '';
    const notifTitle = '🔔 New Booking!';
    const notifBody  = serviceNames
        ? `${customerName} booked ${serviceNames}${shortTime ? ' at ' + shortTime : ''}`
        : `${customerName} made a new booking${shortTime ? ' at ' + shortTime : ''}`;

    // ── 4. Insert in-app notification row for vendor ─────────────────────
    // Adjust column names to match your actual notifications table schema.
    // Common schemas use: user_id | vendor_id | title | message | notification_type
    await db.query(
        `INSERT INTO notifications
         (user_id, title, message, notification_type, is_read, created_at)
       VALUES ($1, $2, $3, 'new_booking', false, NOW())`,
        [vendorId, notifTitle, notifBody]
    ).catch(dbErr => {
      // Non-fatal — notification insert should never break bookings
      console.warn('⚠️ B05: notifications insert failed:', dbErr.message);
    });

    // ── 5. Send FCM push ──────────────────────────────────────────────────
    if (!vendorFcmToken) {
      console.log(`ℹ️ B05: Vendor ${vendorId} has no FCM token — skipping push`);
      return;
    }

    if (!admin.apps.length) {
      console.warn('⚠️ B05: Firebase Admin not initialised — skipping push');
      return;
    }

    await admin.messaging().send({
      token: vendorFcmToken,

      // data-only so Flutter's onMessage handler fires in foreground
      // and can play the custom sound
      data: {
        type:         'NEW_BOOKING',
        booking_id:   String(bookingId),
        title:        notifTitle,
        body:         notifBody,
        booking_date: bookingDate ? String(bookingDate) : '',
        time_slot:    shortTime,
      },

      android: {
        priority: 'high',
        notification: {
          title:        notifTitle,
          body:         notifBody,
          channelId:    'vendor_bookings_v2', // matches kBookingChannel.id in Flutter
          sound:        'vendor_booking_alert', // matches res/raw/vendor_booking_alert.mp3
          defaultSound: false,
          priority:     'high',
        },
      },

      apns: {
        headers: { 'apns-priority': '10' },
        payload: {
          aps: {
            alert: { title: notifTitle, body: notifBody },
            sound: 'booking_alert.caf',   // matches ios/Runner/booking_alert.caf
            badge: 1,
          },
        },
      },
    });

    console.log(`✅ B05: FCM push sent to vendor ${vendorId} for booking ${bookingId}`);

  } catch (err) {
    // Never throw — a notification failure must not affect the booking
    console.error('❌ _notifyVendorNewBooking error:', err.message);
  }
};

module.exports = {
  getDashboardStats,
  getAllShops,
  getShopDetails,
  getAvailableSlots,
  createBooking,
  getMyBookings,
  getBookingDetails,
  cancelBooking,
  addReview,
  getAllCategories,
  getServicesByCategory,
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  updateFCMToken,
  _notifyVendorNewBooking,
};
