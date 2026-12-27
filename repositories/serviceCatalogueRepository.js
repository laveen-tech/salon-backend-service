const db = require('../config/database');

function listCustomerCategories() {
  return db.query(
        `SELECT 
        category_id,
        category_name,
        description,
        icon,
        color,
        display_order,
        (SELECT COUNT(*) FROM services_master 
         WHERE category = sc.category_name AND status = 'active') as services_count
      FROM service_categories sc
      WHERE status = 'active' AND is_active = true
      ORDER BY display_order ASC, category_name ASC`
    );
}

function listServicesByCategory(category) {
  return db.query(
        `SELECT 
        service_id,
        service_name,
        service_description as description,
        default_duration_minutes as duration_minutes,
        base_price,
        category,
        image_url
      FROM services_master
      WHERE category = $1 AND status = 'active' AND is_available = true
      ORDER BY service_name ASC`,
        [category]
    );
}

function listVendorMasterServices() {
  return db.query(
        `SELECT
        service_id,
        service_name,
        service_description AS description,
        default_duration_minutes AS duration_minutes,
        base_price,
        category,
        service_type,
        status
      FROM services_master
      WHERE status = 'active'
        AND deleted_at IS NULL
      ORDER BY service_name`
    );
}

function listVendorServices(vendorId) {
  return db.query(
        `SELECT 
        vs.vendor_service_id,
        vs.service_id,
        vs.vendor_id,
        sm.service_name,
        sm.service_description as description,
        vs.price,
        COALESCE(vs.duration_minutes, sm.default_duration_minutes, 30) as duration_minutes,
        sm.category,
        vs.is_available,
        sm.image_url,
        vs.created_at
      FROM vendor_services vs
      INNER JOIN services_master sm ON vs.service_id = sm.service_id
      WHERE vs.vendor_id = $1 
        AND vs.status = 'active' 
        AND sm.status = 'active'
      ORDER BY sm.category, sm.service_name`,
        [vendorId]
    );
}

module.exports = { listCustomerCategories, listServicesByCategory, listVendorMasterServices, listVendorServices };
