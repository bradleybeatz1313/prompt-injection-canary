import { createObservation } from '../lib/telemetry.js';

const MAX_BODY_BYTES = 512;
const WINDOW_MS = 60_000;
const MAX_EVENTS_PER_WINDOW = 20;
const windows = new Map();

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

  const observation = createObservation(req, await readBody(req));
  if (!consumeRateLimit(observation.network || 'unknown')) {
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

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return req.body.length <= MAX_BODY_BYTES ? parseJson(req.body) : {};
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY_BYTES) return {};
  }
  return parseJson(raw);
}

function parseJson(raw) {
  try { return raw ? JSON.parse(raw) : {}; } catch { return {}; }
}

function isSameOriginRequest(headers) {
  const site = readHeader(headers, 'sec-fetch-site');
  return !site || site === 'same-origin' || site === 'none';
}

function isJsonRequest(headers) {
  const value = readHeader(headers, 'content-type');
  return typeof value === 'string' && value.toLowerCase().split(';', 1)[0].trim() === 'application/json';
}

function declaredBodyTooLarge(headers) {
  const value = Number(readHeader(headers, 'content-length'));
  return Number.isFinite(value) && value > MAX_BODY_BYTES;
}

function consumeRateLimit(key, now = Date.now()) {
  const current = windows.get(key);
  if (!current || now - current.startedAt >= WINDOW_MS) {
    windows.set(key, { startedAt: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= MAX_EVENTS_PER_WINDOW;
}

function readHeader(headers, name) {
  if (typeof headers?.get === 'function') return headers.get(name);
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}
