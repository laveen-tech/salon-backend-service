const { randomUUID } = require('node:crypto');
const multer = require('multer');

const MAX_SHOP_IMAGES = 5;
const bucket = 'salon-images';
const documentBucket = 'salon-documents';
const privatePrefix = 'supabase-private:';
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const memory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: MAX_SHOP_IMAGES, fields: 10, parts: MAX_SHOP_IMAGES + 10 }
});

function usesSupabase() {
  return process.env.SHOP_IMAGE_STORAGE === 'supabase';
}

function matchesSignature({ buffer, mimetype }) {
  if (!buffer) return false;
  switch (mimetype) {
    case 'image/jpeg':
      return buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    case 'image/png':
      return buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    case 'image/webp':
      return buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' &&
        buffer.toString('ascii', 8, 12) === 'WEBP';
    default:
      return false;
  }
}

function photoUpload(disk, multiple = false) {
  const memoryUpload = multiple ? memory.array('images', MAX_SHOP_IMAGES) : memory.single('image');
  return (req, res, next) => {
    const parse = usesSupabase() ? memoryUpload : disk;
    parse(req, res, error => {
      if (error) {
        const tooLarge = error.code === 'LIMIT_FILE_SIZE';
        const tooMany = multiple && (error.code === 'LIMIT_FILE_COUNT' ||
          (error.code === 'LIMIT_UNEXPECTED_FILE' && error.field === 'images'));
        console.warn('[media] image upload rejected', { reason: tooLarge ? 'size_limit' : 'invalid_multipart' });
        return res.status(tooLarge ? 413 : 400).json({
          success: false,
          message: tooLarge ? 'Each image must be 5 MB or smaller.'
            : tooMany ? 'Maximum ' + MAX_SHOP_IMAGES + ' shop images allowed.' : 'Invalid image upload.'
        });
      }
      const files = multiple ? req.files || [] : [req.file].filter(Boolean);
      if (usesSupabase() && files.some(file => !matchesSignature(file))) {
        console.warn('[media] image upload rejected', { reason: 'invalid_file_type' });
        return res.status(400).json({
          success: false,
          message: 'Upload a JPEG, PNG, or WebP image with a matching file type.'
        });
      }
      next();
    });
  };
}

function documentUpload(disk) {
  const parse = memory.single('document');
  return (req, res, next) => {
    if (!usesSupabase()) return disk(req, res, next);
    parse(req, res, error => {
      if (error) {
        console.warn('[media] document upload rejected', {
          reason: error.code === 'LIMIT_FILE_SIZE' ? 'size_limit' : 'invalid_multipart'
        });
        return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
          success: false,
          message: 'Invalid document upload. The limit is 5 MB.'
        });
      }
      const file = req.file;
      const isPdf = file?.mimetype === 'application/pdf' &&
        file.buffer.subarray(0, 5).toString('ascii') === '%PDF-';
      if (file && !isPdf && !matchesSignature(file)) {
        console.warn('[media] document upload rejected', { reason: 'invalid_file_type' });
        return res.status(400).json({ success: false, message: 'Upload a PDF, JPEG, PNG, or WebP document.' });
      }
      next();
    });
  };
}

function storageConfig() {
  const { SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  const key = SUPABASE_SECRET_KEY || SUPABASE_SERVICE_ROLE_KEY;
  const validProjectUrl = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(SUPABASE_URL);
  const publishableKeyUsed = Boolean(key?.startsWith('sb_publishable_'));
  if (!validProjectUrl || !key || publishableKeyUsed) {
    console.error('[storage] invalid Supabase configuration', {
      validProjectUrl,
      serverKeyPresent: Boolean(key),
      publishableKeyUsed
    });
    throw new Error('Media storage requires a Supabase project URL and server key.');
  }
  const headers = { apikey: key };
  if (!key.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + key;
  return { root: new URL(SUPABASE_URL).origin + '/storage/v1/object', headers };
}

async function storageRequest(operation, targetBucket, url, options) {
  const context = { operation, bucket: targetBucket };
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    const timedOut = error.name === 'TimeoutError';
    console.error('[storage] request failed', { ...context, reason: timedOut ? 'timeout' : 'network_error' });
    throw new Error('Supabase Storage ' + operation + (timedOut ? ' timed out.' : ' request failed.'));
  }
  if (!response.ok) {
    const requestId = response.headers.get('sb-request-id') || response.headers.get('x-request-id');
    console.error('[storage] request rejected', {
      ...context,
      status: response.status,
      requestId: /^[a-zA-Z0-9-]{1,80}$/.test(requestId || '') ? requestId : undefined
    });
    throw new Error('Supabase Storage ' + operation + ' failed (HTTP ' + response.status + ').');
  }
  return response;
}

async function writePhoto(file, vendorId, pendingKeys) {
  if (!usesSupabase()) return '/uploads/shops/' + file.filename;

  return writeObject(file, vendorId, pendingKeys, bucket, extensions[file.mimetype]);
}

async function writeObject(file, vendorId, pendingKeys, targetBucket, extension) {
  const { root, headers } = storageConfig();
  const key = 'vendors/' + encodeURIComponent(vendorId) + '/' + randomUUID() + '.' + extension;
  // A timeout may occur after Storage accepted the upload.
  pendingKeys.push(key);
  await storageRequest('upload', targetBucket, root + '/' + targetBucket + '/' + key, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': file.mimetype, 'x-upsert': 'false' },
    body: file.buffer,
    redirect: 'error',
    signal: AbortSignal.timeout(15000)
  });
  return targetBucket === documentBucket ? privatePrefix + key : root + '/public/' + bucket + '/' + key;
}

async function writeDocument(file, vendorId, pendingKeys) {
  if (!usesSupabase()) return '/uploads/shops/' + file.filename;
  const extension = file.mimetype === 'application/pdf' ? 'pdf' : extensions[file.mimetype];
  return writeObject(file, vendorId, pendingKeys, documentBucket, extension);
}

async function readableDocument(row) {
  const reference = row.document_url;
  if (!reference?.startsWith(privatePrefix)) return row;
  const { root, headers } = storageConfig();
  const key = reference.slice(privatePrefix.length);
  if (!/^vendors\/[0-9]+\/[0-9a-f-]+\.(pdf|jpg|png|webp)$/.test(key)) {
    throw new Error('Invalid stored document reference.');
  }
  const response = await storageRequest('sign', documentBucket, root + '/sign/' + documentBucket + '/' + key, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expiresIn: 900 }),
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
  const { signedURL } = await response.json().catch(() => ({})) || {};
  if (typeof signedURL !== 'string' || !signedURL.startsWith('/object/sign/' + documentBucket + '/')) {
    console.error('[storage] invalid signing response', { bucket: documentBucket });
    throw new Error('Unexpected document URL from Storage.');
  }
  return { ...row, document_url: root.slice(0, -'/object'.length) + signedURL };
}

async function discardPhotos(keys, targetBucket = bucket) {
  if (!keys.length) return;
  try {
    const { root, headers } = storageConfig();
    await storageRequest('cleanup', targetBucket, root + '/' + targetBucket, {
      method: 'DELETE',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: keys }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
  } catch {
    console.error('[storage] cleanup incomplete', { bucket: targetBucket, objectCount: keys.length });
  }
}

function discardDocuments(keys) {
  return discardPhotos(keys, documentBucket);
}

module.exports = {
  MAX_SHOP_IMAGES, usesSupabase, photoUpload, writePhoto, discardPhotos,
  documentUpload, writeDocument, readableDocument, discardDocuments
};
