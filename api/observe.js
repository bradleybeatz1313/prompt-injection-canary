import { createObservation } from '../lib/telemetry.js';

const MAX_BODY_BYTES = 512;
const WINDOW_MS = 60_000;
const MAX_EVENTS_PER_WINDOW = 20;
const MAX_TRACKED_NETWORKS = 1_000;
const rateLimiter = createRateLimiter({
  windowMs: WINDOW_MS,
  maxEvents: MAX_EVENTS_PER_WINDOW,
  maxKeys: MAX_TRACKED_NETWORKS
});

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }
  if (!isSameOriginRequest(req.headers)) return res.status(403).json({ ok: false, error: 'cross_site_request' });
  if (!isJsonRequest(req.headers)) return res.status(415).json({ ok: false, error: 'unsupported_media_type' });
  if (declaredBodyTooLarge(req.headers)) return res.status(413).json({ ok: false, error: 'payload_too_large' });

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    const status = error?.statusCode === 413 ? 413 : 400;
    const code = status === 413 ? 'payload_too_large' : 'invalid_json';
    return res.status(status).json({ ok: false, error: code });
  }

  const observation = createObservation(req, body);
  if (!rateLimiter.consume(observation.network || 'unknown')) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ ok: false, error: 'rate_limited' });
  }
  try {
    console.info(JSON.stringify(observation));
  } catch {
    return res.status(503).json({ ok: false, error: 'logging_unavailable' });
  }
  return res.status(202).json({ ok: true, recorded: true });
}

async function readJsonBody(req) {
  if (req.body !== undefined) return parseSizedBody(req.body);

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BODY_BYTES) throw requestError(413);
    chunks.push(bytes);
  }
  return parseJson(Buffer.concat(chunks).toString('utf8'));
}

function parseSizedBody(body) {
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
    if (body.byteLength > MAX_BODY_BYTES) throw requestError(413);
    return parseJson(Buffer.from(body).toString('utf8'));
  }
  if (typeof body === 'string') {
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw requestError(413);
    return parseJson(body);
  }

  let raw;
  try {
    raw = JSON.stringify(body);
  } catch {
    throw requestError(400);
  }
  if (typeof raw !== 'string') throw requestError(400);
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) throw requestError(413);
  return validateBody(body);
}

function parseJson(raw) {
  try {
    return validateBody(raw ? JSON.parse(raw) : {});
  } catch (error) {
    if (error?.statusCode) throw error;
    throw requestError(400);
  }
}

function validateBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw requestError(400);
  return body;
}

function requestError(statusCode) {
  return Object.assign(new Error('invalid request body'), { statusCode });
}

function isSameOriginRequest(headers) {
  const site = readHeader(headers, 'sec-fetch-site')?.toLowerCase();
  if (site && site !== 'same-origin') return false;

  const origin = readHeader(headers, 'origin');
  if (!origin) return site === 'same-origin';

  const host = firstHeaderValue(readHeader(headers, 'x-forwarded-host') || readHeader(headers, 'host'));
  const protocol = firstHeaderValue(readHeader(headers, 'x-forwarded-proto')) || 'https';
  if (!host || !/^https?$/.test(protocol)) return false;
  try {
    return new URL(origin).origin === new URL(`${protocol}://${host}`).origin;
  } catch {
    return false;
  }
}

function isJsonRequest(headers) {
  const value = readHeader(headers, 'content-type');
  return typeof value === 'string' && value.toLowerCase().split(';', 1)[0].trim() === 'application/json';
}

function declaredBodyTooLarge(headers) {
  const value = Number(readHeader(headers, 'content-length'));
  return Number.isFinite(value) && value > MAX_BODY_BYTES;
}

export function createRateLimiter({ windowMs, maxEvents, maxKeys }) {
  const entries = new Map();
  return {
    consume(key, now = Date.now()) {
      for (const [candidate, value] of entries) {
        if (now - value.startedAt >= windowMs) entries.delete(candidate);
      }

      const current = entries.get(key);
      if (current) {
        current.count += 1;
        return current.count <= maxEvents;
      }

      while (entries.size >= maxKeys) entries.delete(entries.keys().next().value);
      entries.set(key, { startedAt: now, count: 1 });
      return true;
    },
    get size() { return entries.size; }
  };
}

function firstHeaderValue(value) {
  return typeof value === 'string' ? value.split(',', 1)[0].trim().toLowerCase() : '';
}

function readHeader(headers, name) {
  if (typeof headers?.get === 'function') return headers.get(name);
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}
