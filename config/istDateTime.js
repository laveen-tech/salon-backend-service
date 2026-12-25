const IST_TIME_ZONE = 'Asia/Kolkata';

const getISTDateString = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: IST_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type)?.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
};

const addDaysToDateString = (dateString, days) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) throw new TypeError('Expected date in YYYY-MM-DD format.');
  const [year, month, day] = dateString.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};

const getISTDateParts = (dateString) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) return null;
  const date = new Date(`${dateString}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateString) return null;
  return { year: date.getUTCFullYear(), month: date.getUTCMonth(), day: date.getUTCDate() };
};

// Booking dates and times are IST wall-clock values, independent of server timezone.
const getISTBookingStart = (date, time) => {
  if (typeof date !== 'string' || !getISTDateParts(date) || typeof time !== 'string') return null;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)(?::00)?$/.exec(time);
  if (!match) return null;
  const timestamp = Date.parse(`${date}T${match[1].padStart(2, '0')}:${match[2]}:00+05:30`);
  return Number.isFinite(timestamp) ? timestamp : null;
};

module.exports = { IST_TIME_ZONE, getISTDateString, addDaysToDateString, getISTDateParts, getISTBookingStart };
