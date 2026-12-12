const normalizePhoneNumber = (value) => {
  const raw = String(value || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  if (raw.startsWith('+') && digits.length >= 8 && digits.length <= 15) {
    return `+${digits}`;
  }
  return null;
};

const phoneLookupValues = (canonical) =>
  canonical.startsWith('+91') && canonical.length === 13
    ? [canonical, canonical.slice(3)]
    : [canonical];

module.exports = { normalizePhoneNumber, phoneLookupValues };
