'use strict';

const http = require('node:http');
const { randomBytes, timingSafeEqual } = require('node:crypto');

const HOST = '127.0.0.1';
const PORT = 32179;
const BASE = `http://${HOST}:${PORT}`;

function matchesToken(candidate, token) {
  if (typeof candidate !== 'string' || candidate.length !== token.length) return false;
  const supplied = Buffer.from(candidate);
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function startBrowserBridge({ token, source, push, port = PORT }) {
  const installKey = randomBytes(24).toString('hex');
  const authority = `${HOST}:${port}`;
  const base = port === PORT ? BASE : `http://${authority}`;
  const installPath = `/install/${installKey}/GIFA.user.js`;
  const server = http.createServer(async (req, res) => {
    const reply = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    if (req.headers.host !== authority) return reply(403, { ok: false });
    if (req.method === 'GET' && req.url === installPath) {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      const pairing = JSON.stringify({ token, endpoint: base });
      res.end(source.replace('null; // GIFA_LOCAL_PAIRING', () => pairing + ';'));
      return;
    }
    if (req.method !== 'POST' || req.url !== '/push') return reply(404, { ok: false });
    if (!matchesToken(req.headers['x-gifa-token'], token)) return reply(403, { ok: false, message: '请重新安装 GIFA 脚本' });
    if (req.headers['content-type'] !== 'application/json') return reply(415, { ok: false });
    let body = '';
    try {
      for await (const chunk of req) {
        body += chunk.toString('utf8');
        if (body.length > 4096) return reply(413, { ok: false });
      }
      const data = JSON.parse(body);
      if (typeof data?.url !== 'string' || typeof data?.save !== 'boolean') return reply(400, { ok: false });
      const result = await push(data);
      return reply(result.ok ? 200 : 400, result);
    } catch {
      return reply(400, { ok: false, message: '无法处理该视频链接' });
    }
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 10000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      server.removeListener('error', reject);
      resolve({ installUrl: base + installPath, close: () => server.close() });
    });
  });
}

module.exports = { startBrowserBridge };
