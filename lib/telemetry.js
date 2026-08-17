import net from 'node:net';

const MAX_USER_AGENT = 160;
const MAX_PATH = 160;
const MAX_REQUEST_ID = 128;

export function getClientIp(headers = {}) {
  const forwarded = readHeader(headers, 'x-forwarded-for');
  const candidate = forwarded?.split(',')[0]?.trim() || readHeader(headers, 'x-real-ip')?.trim();
  return net.isIP(candidate) ? candidate : null;
}

export function maskIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.');
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  if (family === 6) {
    const normalized = expandIpv6(ip);
    return normalized ? `${normalized.slice(0, 3).join(':')}::/48` : null;
  }
  return null;
}

export function safePagePath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/';
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, '');
  try {
    return new URL(clean, 'https://canary.invalid').pathname.slice(0, MAX_PATH) || '/';
  } catch {
    return '/';
  }
}

export function createObservation(req, body = {}) {
  const ip = getClientIp(req.headers);
  return {
    event: 'canary_page_view',
    timestamp: new Date().toISOString(),
    requestId: boundedHeader(req.headers, 'x-vercel-id', MAX_REQUEST_ID),
    network: maskIp(ip),
    page: safePagePath(body.page),
    method: String(req.method || 'POST').slice(0, 12),
    userAgent: boundedHeader(req.headers, 'user-agent', MAX_USER_AGENT) || 'unknown'
  };
}

function readHeader(headers, name) {
  if (typeof headers?.get === 'function') return headers.get(name);
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function boundedHeader(headers, name, limit) {
  const value = readHeader(headers, name);
  return typeof value === 'string' && value ? value.slice(0, limit) : null;
}

function expandIpv6(ip) {
  const [left = '', right = ''] = ip.split('::');
  const leftParts = left ? left.split(':') : [];
  const rightParts = right ? right.split(':') : [];
  const missing = 8 - leftParts.length - rightParts.length;
  if (missing < 0 || (!ip.includes('::') && missing !== 0)) return null;
  const parts = [...leftParts, ...Array(missing).fill('0'), ...rightParts];
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{0,4}$/i.test(part))) return null;
  return parts.map((part) => (part || '0').padStart(4, '0'));
}
