import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { createRateLimiter } from '../api/observe.js';
import { createObservation, getClientIp, maskIp, safePagePath } from '../lib/telemetry.js';

test('uses the first valid forwarded address', () => {
  assert.equal(getClientIp({ 'x-forwarded-for': '203.0.113.41, 10.0.0.2' }), '203.0.113.41');
  assert.equal(getClientIp({ 'x-forwarded-for': 'not-an-ip' }), null);
});

test('masks IPv4 and IPv6 before logging', () => {
  assert.equal(maskIp('203.0.113.41'), '203.0.113.0/24');
  assert.equal(maskIp('2001:db8:1234:5678::9'), '2001:0db8:1234::/48');
  assert.equal(maskIp('invalid'), null);
});

test('keeps only a same-origin pathname', () => {
  assert.equal(safePagePath('/probe?token=secret#fragment'), '/probe');
  assert.equal(safePagePath('//attacker.example'), '/');
  assert.equal(safePagePath('https://attacker.example'), '/');
});

test('creates bounded observations without raw IP, query, or geo fields', () => {
  const observation = createObservation({
    method: 'POST',
    headers: {
      'x-forwarded-for': '198.51.100.72',
      'user-agent': 'A'.repeat(300),
      'x-vercel-id': 'R'.repeat(300)
    }
  }, { page: '/canary?token=secret' });

  assert.equal(observation.network, '198.51.100.0/24');
  assert.equal(observation.page, '/canary');
  assert.equal(observation.userAgent.length, 160);
  assert.equal(observation.requestId.length, 128);
  assert.equal('ip' in observation, false);
  assert.equal('geo' in observation, false);
});

test('accepts a bounded same-origin JSON observation', async () => {
  const result = await invoke({
    method: 'POST',
    headers: baseHeaders('198.51.100.10'),
    body: { page: '/canary?token=secret' }
  });
  assert.equal(result.statusCode, 202);
  assert.deepEqual(result.body, { ok: true, recorded: true });
});

test('rejects wrong methods, cross-site requests, media types, and oversized bodies', async () => {
  assert.equal((await invoke({ method: 'GET', headers: {} })).statusCode, 405);
  assert.equal((await invoke({ method: 'POST', headers: { ...baseHeaders('198.51.100.11'), 'sec-fetch-site': 'cross-site' }, body: {} })).statusCode, 403);
  assert.equal((await invoke({ method: 'POST', headers: { ...baseHeaders('198.51.100.12'), 'content-type': 'text/plain' }, body: '{}' })).statusCode, 415);
  assert.equal((await invoke({ method: 'POST', headers: { ...baseHeaders('198.51.100.13'), 'content-length': '513' }, body: {} })).statusCode, 413);
});

test('rejects oversized parsed and streamed bodies by byte length', async () => {
  const parsed = await invoke({
    method: 'POST',
    headers: baseHeaders('198.51.100.14'),
    body: { padding: 'x'.repeat(10_000) }
  });
  const ascii = await invoke(streamRequest('x'.repeat(513), '198.51.100.15'));
  const multibyte = await invoke(streamRequest(JSON.stringify({ padding: '🙂'.repeat(130) }), '198.51.100.16'));

  assert.equal(parsed.statusCode, 413);
  assert.equal(ascii.statusCode, 413);
  assert.equal(multibyte.statusCode, 413);
});

test('rejects malformed streamed JSON', async () => {
  const result = await invoke(streamRequest('{not-json', '198.51.100.17'));
  assert.equal(result.statusCode, 400);
  assert.equal(result.body.error, 'invalid_json');
});

test('requires same-origin evidence', async () => {
  const hostile = await invoke({
    method: 'POST',
    headers: {
      ...baseHeaders('198.51.100.18'),
      host: 'canary.example',
      origin: 'https://attacker.example',
      'sec-fetch-site': undefined
    },
    body: {}
  });
  const verified = await invoke({
    method: 'POST',
    headers: {
      ...baseHeaders('198.51.100.19'),
      host: 'canary.example',
      origin: 'https://canary.example',
      'sec-fetch-site': undefined
    },
    body: {}
  });
  const unproven = await invoke({
    method: 'POST',
    headers: { ...baseHeaders('198.51.100.20'), 'sec-fetch-site': undefined },
    body: {}
  });

  assert.equal(hostile.statusCode, 403);
  assert.equal(verified.statusCode, 202);
  assert.equal(unproven.statusCode, 403);
});

test('bounds local rate-limit state', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, maxEvents: 20, maxKeys: 2 });
  limiter.consume('network-a', 0);
  limiter.consume('network-b', 1);
  limiter.consume('network-c', 2);

  assert.equal(limiter.size, 2);
  assert.equal(limiter.consume('network-a', 3), true);
  assert.equal(limiter.size, 2);
});

test('rate limits repeated events from one masked network', async () => {
  let result;
  for (let index = 0; index < 21; index += 1) {
    result = await invoke({ method: 'POST', headers: baseHeaders('192.0.2.44'), body: { page: '/' } });
  }
  assert.equal(result.statusCode, 429);
  assert.equal(result.headers.get('retry-after'), '60');
});

test('reports a logging failure instead of claiming the event was recorded', async () => {
  const original = console.info;
  console.info = () => { throw new Error('sink unavailable'); };
  try {
    const result = await invoke({ method: 'POST', headers: baseHeaders('203.0.113.220'), body: { page: '/' } });
    assert.equal(result.statusCode, 503);
    assert.equal(result.body.error, 'logging_unavailable');
  } finally {
    console.info = original;
  }
});

function baseHeaders(ip) {
  return {
    'content-type': 'application/json; charset=utf-8',
    'sec-fetch-site': 'same-origin',
    'x-forwarded-for': ip,
    'user-agent': 'test-agent'
  };
}

function streamRequest(raw, ip) {
  return {
    method: 'POST',
    headers: baseHeaders(ip),
    async *[Symbol.asyncIterator]() { yield Buffer.from(raw); }
  };
}

async function invoke(req) {
  const headers = new Map();
  const response = {
    statusCode: 200,
    body: null,
    setHeader(name, value) { headers.set(name.toLowerCase(), String(value)); },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
  await handler(req, response);
  return { statusCode: response.statusCode, body: response.body, headers };
}
