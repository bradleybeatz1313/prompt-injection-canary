# Prompt Injection Canary

A transparent Vercel canary for testing whether automated agents repeat or act on untrusted webpage instructions.

## Logging contract

`POST /api/observe` writes one structured event to Vercel function logs: masked network prefix (`/24` for IPv4, `/48` for IPv6), pathname without query parameters or fragments, method, truncated user agent, timestamp, and bounded request ID.

The endpoint fails closed unless request metadata proves same-origin, measures parsed and streamed bodies by raw byte length, rejects malformed JSON, and bounds its warm-instance per-network rate-limit state. The production Vercel project also enforces a firewall rule of 30 requests per 60 seconds per IP on `/api/observe`. The app never stores the full address, sets cookies, fingerprints visitors, returns network data to the browser, or uses a database. Vercel's own platform logs, retention, firewall, and access controls still apply.

## Verify locally

```bash
npm test
npm run build
npm start
```

Open <http://localhost:3000>. The page calls `/api/observe` once per load. The visible injection string is inert text.
