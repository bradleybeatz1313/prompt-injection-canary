import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import observe from '../api/observe.js';
const root = join(process.cwd(), 'public');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
createServer(async (req, res) => {
  if (req.url === '/api/observe') return observe(req, adapter(res));
  const pathname = req.url === '/' ? '/index.html' : new URL(req.url, 'http://localhost').pathname;
  if (!['/index.html', '/styles.css', '/script.js'].includes(pathname)) return res.writeHead(404).end('Not found');
  try { const content = await readFile(join(root, pathname)); res.writeHead(200, { 'Content-Type': types[extname(pathname)] }); res.end(content); }
  catch { res.writeHead(404).end('Not found'); }
}).listen(3000, () => console.log('Canary running at http://localhost:3000'));
function adapter(res) { return { setHeader:(n,v)=>res.setHeader(n,v), status(code){res.statusCode=code;return this;}, json(value){res.end(JSON.stringify(value));return this;} }; }
