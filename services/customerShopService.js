const {
  findShops, findVisibleShop, getApprovedImages, getAvailableServices, getRecentReviews
} = require('../repositories/customerShopRepository');

function reviewForDisplay(review) {
  const names = (review.customer_name || '').trim().split(/\s+/);
  const first = names[0] || 'Customer';
  const initial = names.length > 1 ? ' ' + Array.from(names[names.length - 1])[0] + '.' : '';
  const { customer_photo, ...fields } = review;
  return { ...fields, customer_name: first + initial };
}

async function loadCustomerShopDetails(shopId) {
  const shop = await findVisibleShop(shopId);
  if (shop.rows.length === 0) return null;

  const shopData = shop.rows[0];
  const [images, services, reviews] = await Promise.all([
    getApprovedImages(shopData.vendor_id),
    getAvailableServices(shopData.vendor_id),
    getRecentReviews(shopData.vendor_id)
  ]);

  return {
    ...shopData,
    images: images.rows,
    services: services.rows,
    reviews: reviews.rows.map(reviewForDisplay)
  };
}

async function loadCustomerShops({ city, search, category, sort_by, page, limit, latitude, longitude }) {
  const { rows, total } = await findShops({ city, search, category, sort_by, page, limit, latitude, longitude });
  return {
    shops: rows,
    pagination: {
      total,
      page: parseInt(page),
      limit: parseInt(limit),
      totalPages: Math.ceil(total / limit)
    }
  };
}

module.exports = { loadCustomerShopDetails, loadCustomerShops, reviewForDisplay };
