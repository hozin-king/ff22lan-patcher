'use strict';

// Garena connect replacement (port 5000, CONNECT_PORT).
//
// The client SDK (com.beetalk.sdk / MSDK) is patched to talk to
// http://127.0.0.1:8080/g... instead of https://*.garena.com, and the loopback
// proxy forwards those paths here. This server answers with a local guest
// account so the login screen works with no internet.
//
// It has no dependencies: plain node:http only, so it always starts inside the
// embedded Node runtime.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.CONNECT_PORT || 5000);
const APP_ID = 100067;

function dataDir() {
  return process.env.FF22_DATA_DIR || path.join(process.cwd(), 'data');
}

function guestFile() {
  return path.join(dataDir(), 'garena-guest.json');
}

// One permanent local guest account, reused on every launch so the UID, open_id
// and tokens stay stable.
function loadGuest() {
  try {
    const g = JSON.parse(fs.readFileSync(guestFile(), 'utf8'));
    if (g && g.uid && g.open_id) return g;
  } catch (_) {}
  const uid = 900000000 + (crypto.randomInt(1, 99999999));
  const guest = {
    uid,
    open_id: String(uid),
    nickname: 'Guest' + String(uid).slice(-5),
    create_time: Math.floor(Date.now() / 1000),
  };
  return guest;
}

let guest = null;
function getGuest() {
  if (!guest) {
    guest = loadGuest();
    persist(guest);
  }
  return guest;
}

function persist(g) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(guestFile(), JSON.stringify(g));
  } catch (e) {
    console.log('[connect] persist failed: ' + e.message);
  }
}

function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

// Gives the guest a fresh token pair and stores it on the guest record.
function issueTokens(g) {
  const now = Math.floor(Date.now() / 1000);
  g.access_token = newToken();
  g.refresh_token = newToken();
  g.access_expiry = now + 1296000;
  g.refresh_expiry = now + 2592000;
  g.updated = now;
  persist(g);
  return g;
}

function tokenPayload(g) {
  return {
    access_token: g.access_token,
    refresh_token: g.refresh_token,
    token_type: 'Bearer',
    expiry_time: g.access_expiry,
    refresh_expiry_time: g.refresh_expiry,
    expires_in: g.access_expiry - Math.floor(Date.now() / 1000),
    open_id: g.open_id,
    uid: Number(g.uid),
    code: 0,
    status: 0,
    platform: 4,
    main_active_platform: 4,
    login_type: 2,
    login_platform: 4,
    app_id: APP_ID,
    create_time: g.create_time,
    scope: ['get_user_info', 'get_friends', 'payment', 'send_request'],
  };
}

function inspectPayload(g) {
  return {
    expiry_time: g.access_expiry,
    uid: Number(g.uid),
    open_id: g.open_id,
    main_active_platform: 4,
    app_id: APP_ID,
    platform: 4,
    create_time: g.create_time,
    scope: ['get_user_info', 'get_friends', 'payment', 'send_request'],
    login_type: 2,
    login_platform: 4,
  };
}

function send(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= 262144) chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(''));
  });
}

function parseBody(raw, type) {
  if (!raw) return {};
  try {
    if (/json/i.test(type || '')) return JSON.parse(raw);
    if (/x-www-form-urlencoded/i.test(type || '') || /^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(raw)) {
      const out = {};
      for (const pair of raw.split('&')) {
        const i = pair.indexOf('=');
        if (i < 0) continue;
        out[decodeURIComponent(pair.slice(0, i))] = decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
      }
      return out;
    }
    return JSON.parse(raw);
  } catch (_) {
    return { _raw: raw };
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  const raw = await readBody(req);
  const body = parseBody(raw, req.headers['content-type']);

  const summary = Object.keys(body)
    .filter((k) => !/token|secret|password|sign/i.test(k))
    .map((k) => k + '=' + String(body[k]).slice(0, 40))
    .join(' ');
  console.log('[connect] ' + req.method + ' ' + req.url.slice(0, 200) +
    (summary ? ' body{' + summary + '}' : ''));

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    });
    res.end();
    return;
  }

  const g = getGuest();

  if (p === '/health') return send(res, 200, { status: 'ok', service: 'ff22-connect' });
  if (p === '/app/info/get') return send(res, 200, { status: 0, client_log: false, app_id: APP_ID });

  // Token refresh: keep the open_id, hand out a new pair.
  if (p.endsWith('/oauth/token') && req.method === 'POST') {
    issueTokens(g);
    return send(res, 200, tokenPayload(g));
  }

  if (p.endsWith('/oauth/token/inspect')) return send(res, 200, inspectPayload(g));
  if (p.endsWith('/oauth/token/verify')) return send(res, 200, inspectPayload(g));

  if (p.endsWith('/oauth/logout')) {
    return send(res, 200, { result: 0, success: 'true' });
  }

  // Graph-style profile calls.
  if (/\/me$/.test(p)) {
    return send(res, 200, {
      id: g.open_id,
      uid: Number(g.uid),
      open_id: g.open_id,
      name: g.nickname,
      nickname: g.nickname,
      first_name: g.nickname,
      last_name: '',
      email: g.uid + '@ff22.local',
      platform: 4,
      main_active_platform: 4,
      app_id: APP_ID,
    });
  }
  if (/\/me\/(friends|permissions)$/.test(p)) {
    return send(res, 200, { data: [], summary: { total_count: 0 } });
  }

  // Guest / anonymous login, and anything else that looks like an auth call:
  // answer with a valid token pair.
  if (/guest|anonymous|login|sso|token/i.test(p) || /grant_type|open_id|uid/i.test(raw)) {
    if (!g.access_token) issueTokens(g);
    return send(res, 200, Object.assign({}, tokenPayload(g), { nickname: g.nickname }));
  }

  // Unknown SDK call: accept and drop, so the SDK does not fail the login.
  return send(res, 200, {
    status: 0,
    code: 0,
    result: 0,
    success: true,
    open_id: g.open_id,
    uid: Number(g.uid),
    app_id: APP_ID,
  });
});

// Anti-crash: bind retry forever with capped backoff, never crash.
let connectAttempt = 0;
(function tryListenConnect() {
  const onError = (err) => {
    connectAttempt += 1;
    const delay = Math.min(30000, 1000 * Math.min(connectAttempt, 30));
    console.log('[connect] bind gagal (' + err.message + '); muat ulang #' + connectAttempt + ' dalam ' + delay + 'ms');
    const t = setTimeout(tryListenConnect, delay);
    if (t.unref) t.unref();
  };
  server.once('error', onError);
  server.listen(PORT, '0.0.0.0', () => {
    server.removeListener('error', onError);
    server.on('error', (err) => console.log('[connect] runtime error ditahan: ' + err.message));
    const g = getGuest();
    console.log('[connect] listening on ' + PORT + ' guest uid=' + g.uid + ' open_id=' + g.open_id);
  });
})();

module.exports = server;
