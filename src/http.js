import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_CODES } from './errors.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml'
};

export function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

/** `error` is the text people read. `code` stays the same between versions, so the client can act on it. */
export function sendError(res, status, message, { code, fields, details, requestId, headers } = {}) {
  const body = { error: message, code: code || DEFAULT_CODES[status] || 'ERROR' };
  if (fields) body.field_errors = fields;
  if (details) body.details = details;
  if (requestId) body.request_id = requestId;
  sendJson(res, status, body, headers);
}

export function sendRedirect(res, location, cookies = []) {
  const headers = { Location: location, 'Cache-Control': 'no-store' };
  if (cookies.length > 0) headers['Set-Cookie'] = cookies;
  res.writeHead(302, headers);
  res.end();
}

const tooLarge = () => {
  const err = new Error('That is too large to upload.');
  err.status = 413;
  return err;
};

/** Reads a JSON body. Anything else is refused, so another site's plain form can never be taken for a save. */
export function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const hasBody = Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'] !== undefined;
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (hasBody && type !== 'application/json') {
      req.resume();
      const err = new Error('Send the details as application/json.');
      err.status = 415;
      return reject(err);
    }
    const chunks = [];
    let total = 0;
    let isTooLarge = Number(req.headers['content-length'] || 0) > maxBytes;
    // The rest of an oversized upload is read and dropped, so the browser gets the answer instead of a broken connection
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) isTooLarge = true;
      if (isTooLarge) chunks.length = 0;
      else chunks.push(chunk);
      if (total > maxBytes * 4) req.destroy(tooLarge());
    });
    req.on('end', () => {
      if (isTooLarge) return reject(tooLarge());
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      try {
        return resolve(raw ? JSON.parse(raw) : {});
      } catch {
        const err = new Error('Invalid JSON payload');
        err.status = 400;
        return reject(err);
      }
    });
    req.on('error', reject);
  });
}

export function sendStaticFile(res, rootDir, relPath, headers = { 'Cache-Control': 'no-cache' }) {
  const resolvedRoot = path.resolve(rootDir);
  const safeRel = relPath.replace(/^\/+/, '');
  const candidate = path.resolve(resolvedRoot, safeRel);

  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
    sendError(res, 403, 'Forbidden path');
    return true;
  }

  let stat;
  try {
    stat = fs.statSync(candidate);
  } catch {
    return false;
  }

  if (!stat.isFile()) return false;
  const ext = path.extname(candidate).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const buf = fs.readFileSync(candidate);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': buf.length,
    ...headers
  });
  res.end(buf);
  return true;
}

/** Sends a private file or export. It is never kept by the browser or a proxy. */
export function sendDownload(res, { body, type, name = null, headers = {} }) {
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...(name ? { 'Content-Disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9._ -]/g, '_')}"` } : {}),
    ...headers
  });
  res.end(body);
}
