import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Game } from './src/game.js';
import { ToyAuth, issueSession } from './src/toyauth.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
/**
 * 入口校验：只放行 B站 Toy 页面。
 *
 * 重要：宝塔面板会重写启动脚本里的环境变量（它会把 ALLOWED_ORIGIN 覆盖成旧域名），
 * 所以这里把 B站的两个域名写成内置默认值，环境变量只做「追加」，不再覆盖默认。
 */
const DEFAULT_TOY_ORIGINS = [
  'https://www.bilibili.com',
  'https://www.bilibilitoy.com',
];
const ALLOWED_ORIGIN_SUFFIXES = process.env.ALLOWED_ORIGIN_SUFFIXES || '';
const ALLOWED_REFERER_PREFIXES = [
  'https://www.bilibili.com/toy/bluefish',
  'https://www.bilibilitoy.com/toy/bluefish',
];
/*
 * 浏览器发起的请求一定带 Referer（实测 B站页面会带完整路径），
 * 脚本通常不带，所以默认要求 Referer。容器若抹掉可临时设 0。
 */
const REQUIRE_REFERER = process.env.REQUIRE_REFERER !== '0';
/* 默认不接受无 Origin 的请求。 */
const ALLOW_NULL_ORIGIN = process.env.ALLOW_NULL_ORIGIN === '1';
const TOY_URL = 'https://www.bilibili.com/toy/bluefish';
const TICKET_REQUIRED = process.env.TICKET_REQUIRED !== '0';
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');

/**
 * 入场票据密钥：优先用环境变量，其次从 DATA_DIR 读取或生成并持久化。
 * 私钥只留在服务器上；客户端只拿到公钥用来感知票据格式。
 */
function loadKeys() {
  if (process.env.TOY_SIGNING_KEY && process.env.TOY_PUBLIC_KEY) {
    return { privateKeyPem: process.env.TOY_SIGNING_KEY, publicKeyPem: process.env.TOY_PUBLIC_KEY };
  }
  const privPath = path.join(DATA_DIR, 'ticket-key.pem');
  const pubPath = path.join(DATA_DIR, 'ticket-pub.pem');
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (_) { /* ignore */ }
  if (fs.existsSync(privPath) && fs.existsSync(pubPath)) {
    return {
      privateKeyPem: fs.readFileSync(privPath, 'utf8'),
      publicKeyPem: fs.readFileSync(pubPath, 'utf8'),
    };
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  try {
    fs.writeFileSync(privPath, privateKeyPem, { mode: 0o600 });
    fs.writeFileSync(pubPath, publicKeyPem);
  } catch (err) {
    console.warn('[bluefish] could not persist ticket key, using in-memory key', err.message);
  }
  return { privateKeyPem, publicKeyPem };
}

const toyAuth = new ToyAuth(loadKeys());
const game = new Game({
  requireTicket: TICKET_REQUIRED,
  ticketVerifier: {
    check: (ticket) => toyAuth.check(ticket),
    bind: (ticket, playerId) => toyAuth.bind(ticket, playerId),
  },
});
const server = http.createServer(handleRequest);
const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

/* 轻量级内存限流：单实例足够挡住普通脚本刷接口/刷连接。 */
const rateBuckets = new Map();
const wsPerIp = new Map();
/* 内置默认 + 环境变量追加（面板会覆盖 ALLOWED_ORIGIN，所以默认值不能丢）。 */
const EXTRA_ORIGINS = (process.env.TOY_ORIGINS || process.env.ALLOWED_ORIGIN || '')
  .split(',')
  .map((v) => v.trim())
  .filter(Boolean);
const ORIGIN_EXACT = [...new Set([...DEFAULT_TOY_ORIGINS, ...EXTRA_ORIGINS])];
const ORIGIN_SUFFIXES = ALLOWED_ORIGIN_SUFFIXES
  .split(',')
  .map((v) => v.trim().toLowerCase().replace(/^\.+/, ''))
  .filter(Boolean);

function clientIp(req) {
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && real) return real;
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function allowRate(key, max, windowMs = 60000) {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start >= windowMs) {
    bucket = { start: now, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count++;
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) {
      if (now - v.start > windowMs * 2) rateBuckets.delete(k);
    }
  }
  return bucket.count <= max;
}

const pageStats = {
  originRejects: 0,
  refererRejects: 0,
  refererMissing: 0,
  refererOriginOnly: 0,
  nulls: 0,
  lastOrigin: '',
  lastReferer: '',
  lastKind: '',
  lastAt: 0,
};

/* 非浏览器客户端 / 无 challenge / 单 IP 账号过多。 */
const botStats = { rejects: 0, challengeRejects: 0, accountRejects: 0, lastUa: '' };
const SCRIPT_UA = /python|curl|wget|node|undici|axios|okhttp|go-http|java\/|reqwest|httpclient|postman|insomnia|libwww|httpie|powershell|scrapy/i;
const BROWSER_UA = /Mozilla\/|AppleWebKit\/|Chrome\/|Safari\/|Firefox\//i;

/*
 * 浏览器发起跨域 fetch 一定带 Sec-Fetch-*；脚本默认不带。
 * 老客户端可能不带，设 REQUIRE_SEC_FETCH=0 可关掉这项。
 */
const REQUIRE_SEC_FETCH = process.env.REQUIRE_SEC_FETCH !== '0';

function looksLikeBrowser(req) {
  const ua = String(req.headers['user-agent'] || '');
  if (!ua || ua.length < 20) return false;
  if (SCRIPT_UA.test(ua)) return false;
  if (!BROWSER_UA.test(ua)) return false;
  if (REQUIRE_SEC_FETCH) {
    const mode = String(req.headers['sec-fetch-mode'] || '').toLowerCase();
    if (mode !== 'cors' && mode !== 'same-origin' && mode !== 'navigate') return false;
  }
  return true;
}

/* ---------------- 封禁：脚本/捣乱者，不影响普通玩家 ---------------- */

const BAN_FILE = path.join(DATA_DIR, 'bans.json');
const bans = { ips: {}, accounts: {} };
try {
  const raw = JSON.parse(fs.readFileSync(BAN_FILE, 'utf8'));
  if (raw && typeof raw === 'object') {
    if (raw.ips && typeof raw.ips === 'object') bans.ips = raw.ips;
    if (raw.accounts && typeof raw.accounts === 'object') bans.accounts = raw.accounts;
  }
} catch (_) { /* 首次运行没有文件 */ }

function saveBans() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(BAN_FILE, JSON.stringify(bans));
  } catch (err) {
    console.warn('[bluefish] 保存封禁表失败:', err.message);
  }
}

function banIp(ip, seconds, reason) {
  if (!ip) return;
  bans.ips[ip] = { until: Date.now() + seconds * 1000, reason: String(reason || '').slice(0, 60) };
  saveBans();
}

function banActive(until) {
  return Number(until) > Date.now();
}

function isBannedIp(ip) {
  const entry = bans.ips[ip];
  if (!entry) return false;
  if (banActive(entry.until)) return true;
  delete bans.ips[ip];
  saveBans();
  return false;
}

function isBannedAccount(key) {
  const entry = bans.accounts[key];
  if (!entry) return false;
  if (banActive(entry.until)) return true;
  delete bans.accounts[key];
  saveBans();
  return false;
}

/* 脚本特征触发次数：短时间多次被拒就自动封 IP（可关）。 */
const AUTO_BAN = process.env.AUTO_BAN === '1';
const abuseHits = new Map();
function noteAbuse(ip) {
  const now = Date.now();
  let hit = abuseHits.get(ip);
  if (!hit || now - hit.start > 10 * 60 * 1000) {
    hit = { start: now, count: 0 };
    abuseHits.set(ip, hit);
  }
  hit.count++;
  if (!AUTO_BAN) return false;
  if (hit.count >= 8 && !isBannedIp(ip)) {
    banIp(ip, 3600, 'auto: script requests');
    try { game.kickIp(ip, 'banned'); } catch (_) { /* ignore */ }
    console.warn('[bluefish] 自动封禁脚本 IP', ip, '命中', hit.count);
    return true;
  }
  return false;
}

const ipAccounts = new Map();
function trackAccount(ip, accountKey) {
  const now = Date.now();
  let entry = ipAccounts.get(ip);
  if (!entry || now - entry.start > 3600_000) {
    entry = { start: now, ids: new Set() };
    ipAccounts.set(ip, entry);
  }
  if (entry.ids.has(accountKey)) return !isBannedAccount(accountKey);
  if (isBannedAccount(accountKey)) return false;
  if (entry.ids.size >= 2) {
    botStats.accountRejects++;
    return false;
  }
  entry.ids.add(accountKey);
  if (ipAccounts.size > 2000) {
    for (const [k, v] of ipAccounts) {
      if (now - v.start > 3600_000) ipAccounts.delete(k);
    }
  }
  return true;
}

function noteReject(kind, origin, referer) {
  if (kind === 'origin') pageStats.originRejects++;
  else if (kind === 'referer') pageStats.refererRejects++;
  else pageStats.refererMissing++;
  pageStats.lastKind = kind;
  pageStats.lastOrigin = String(origin || '(none)').slice(0, 80);
  pageStats.lastReferer = String(referer || '(none)').slice(0, 120);
  pageStats.lastAt = Date.now();
  const total = pageStats.originRejects + pageStats.refererRejects + pageStats.refererMissing;
  if (total <= 20 || total % 50 === 0) {
    console.warn('[bluefish] page rejected', kind, 'origin=', pageStats.lastOrigin, 'referer=', pageStats.lastReferer, 'total', total);
  }
  return false;
}

function pageRejectReason() {
  if (pageStats.lastKind === 'referer') return 'referer rejected';
  if (pageStats.lastKind === 'missing') return 'referer required';
  return 'origin rejected';
}

/**
 * 校验入口：Origin 必须是 B站 Toy 域名，Referer 必须是 Toy 页面路径。
 *
 * 注意：这两个头都由客户端控制，脚本可以伪造。
 * 真正准入仍是服务器签名票据 + 单账号绑定 + 限流。
 */
function pageAllowed(req, opts = {}) {
  const refererMode = opts.referer || (REQUIRE_REFERER ? 'require' : 'off');
  const rawOrigin = req.headers.origin;

  if (!rawOrigin || rawOrigin === 'null') {
    if (!ALLOW_NULL_ORIGIN) return noteReject('origin', rawOrigin, req.headers.referer);
    pageStats.nulls++;
  } else {
    const origin = String(rawOrigin).trim();
    if (!ORIGIN_EXACT.includes('*') && !ORIGIN_EXACT.includes(origin)) {
      let host = '';
      try { host = new URL(origin).hostname.toLowerCase(); } catch (_) { host = ''; }
      let ok = false;
      for (const suffix of ORIGIN_SUFFIXES) {
        if (host && (host === suffix || host.endsWith(`.${suffix}`))) { ok = true; break; }
      }
      if (!ok) return noteReject('origin', origin, req.headers.referer);
    }
  }

  if (refererMode === 'off') return true;

  const referer = req.headers.referer;
  const hasReferer = typeof referer === 'string' && referer.length > 0;
  if (!hasReferer) {
    if (refererMode === 'require') return noteReject('missing', rawOrigin, '');
    return true;
  }
  if (!ALLOWED_REFERER_PREFIXES.some((p) => referer.startsWith(p))) {
    // 有些客户端按 strict-origin 策略只发 origin：容忍但单独计数。
    let refOrigin = '';
    try { refOrigin = new URL(referer).origin; } catch (_) { refOrigin = ''; }
    if (refOrigin && ORIGIN_EXACT.includes(refOrigin) && (referer === `${refOrigin}/` || referer === refOrigin)) {
      pageStats.refererOriginOnly++;
      return true;
    }
    return noteReject('referer', rawOrigin, referer);
  }
  return true;
}

/* ---------------- B站身份校验：UID + 头像 ---------------- */

/*
 * B站身份校验总开关：
 *   BILI_VERIFY=0 → 跳过 UID / 头像校验（当前按需求关闭）
 *   默认开启
 */
const BILI_VERIFY = process.env.BILI_VERIFY === '1';

const VERIFY_AVATAR = process.env.VERIFY_AVATAR !== '0';
const AVATAR_HOST_SUFFIXES = ['hdslb.com', 'bilibili.com', 'bilivideo.com'];
const avatarCache = new Map();
const uidCache = new Map();
let uidDebugCount = 0;

/* 昵称/头像/ID 任一不合格，对外统一只说「验证不通过」。 */
const VERIFY_FAIL = '验证不通过';

/*
 * 访问密码：请求体里带 "pass" 且等于该值，则跳过身份校验、challenge 与单 IP 账号上限。
 * 前端不渲染任何输入框，只有知道密码的人能通过接口使用。
 */
const ACCESS_PASS = process.env.ACCESS_PASS || 'warpwhile';

function normalizeAvatarUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const withProto = s.startsWith('//') ? `https:${s}` : s;
  let url;
  try { url = new URL(withProto); } catch (_) { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  const okHost = AVATAR_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  return okHost ? withProto : null;
}

async function verifyBiliAvatar(raw) {
  if (!VERIFY_AVATAR) return true;
  const url = normalizeAvatarUrl(raw);
  if (!url) return false;

  const hit = avatarCache.get(url);
  if (hit && Date.now() - hit.at < 3600_000) return hit.ok;

  let ok = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(url, { method: 'GET', signal: controller.signal, redirect: 'follow' });
    clearTimeout(timer);
    const type = String(res.headers.get('content-type') || '');
    ok = res.ok && type.startsWith('image/');
  } catch (_) {
    ok = false;
  }

  if (avatarCache.size > 5000) avatarCache.clear();
  avatarCache.set(url, { ok, at: Date.now() });
  return ok;
}

/**
 * 用 B站公开接口查 UID 是否存在。
 * 返回 true=存在 / false=不存在 / null=查询不可用（网络或接口问题）。
 */
async function lookupBiliUid(mid) {
  const key = String(mid);
  const hit = uidCache.get(key);
  if (hit && Date.now() - hit.at < 3600_000) return hit.ok;

  let ok = null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(
      `https://api.bilibili.com/x/web-interface/card?mid=${encodeURIComponent(key)}`,
      {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          referer: 'https://www.bilibili.com/',
          accept: 'application/json',
        },
      },
    );
    clearTimeout(timer);
    if (res.ok) {
      const json = await res.json().catch(() => null);
      if (json && typeof json.code === 'number') {
        if (json.code === 0 && json.data && json.data.card && json.data.card.mid) ok = true;
        else if (json.code === -404 || json.code === 404) ok = false;
        else {
          // -352 / -412 等是风控或限流，不能据此判定「不存在」。
          ok = null;
          if (uidDebugCount < 10) {
            uidDebugCount++;
            console.warn('[bluefish] UID 查询不确定 mid=', key, 'code=', json.code);
          }
        }
      }
    }
  } catch (_) {
    ok = null;
  }

  if (ok !== null) {
    if (uidCache.size > 2000) uidCache.clear();
    uidCache.set(key, { ok, at: Date.now() });
  }
  return ok;
}

/**
 * 身份校验：
 * 1. toyOpenId 若是纯数字，视为 UID，调 B站接口确认存在（接口不可用时降级为头像校验）。
 * 2. 头像必须是 B站 CDN 上真实可访问的图片。
 */
async function verifyIdentity(profile) {
  const openId = String(profile.toyOpenId || '').trim();
  if (!openId) return { ok: false, why: 'no id' };
  if (!BILI_VERIFY) return { ok: true, via: 'disabled' };
  const numeric = /^\d{1,12}$/.test(openId);
  if (!numeric && openId.length < 4) return { ok: false, why: 'no id' };

  if (numeric) {
    const exists = await lookupBiliUid(openId);
    if (exists === false) return { ok: false, why: 'uid not found' };
    if (exists === true && !(await verifyBiliAvatar(profile.avatar))) {
      return { ok: false, why: 'avatar not found' };
    }
    if (exists === true) return { ok: true, via: 'uid' };
  }

  if (!(await verifyBiliAvatar(profile.avatar))) {
    return { ok: false, why: 'avatar not found' };
  }
  return { ok: true, via: 'avatar' };
}

function isLoopbackAdmin(req) {
  const ip = clientIp(req);
  const loopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  const forwarded = req.headers['x-forwarded-for'] || req.headers['x-real-ip'];
  return loopback && !forwarded;
}

function rejectRate(res) {
  sendJson(res, 429, { ok: false, error: 'too many requests' }, { 'Retry-After': '30' });
}

/* 给慢连接和超大请求设硬上限，降低慢速攻击面。 */
server.headersTimeout = 10000;
server.requestTimeout = 15000;
server.keepAliveTimeout = 5000;
server.timeout = 0;
server.maxConnections = 256;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(), camera=(), microphone=()',
};

function sendJson(res, status, body, extra = {}) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Content-Length': Buffer.byteLength(raw),
    ...extra,
  });
  res.end(raw);
}

function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleJsonPost(req, res, handler) {
  try {
    const raw = await readBody(req);
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch (_) {
      sendJson(res, 400, { ok: false, error: 'invalid json' });
      return;
    }
    const result = await handler(body);
    sendJson(res, result.status || 200, result.body);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message || 'bad request' });
  }
}

async function handleRequest(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const ip = clientIp(req);

  if (pathname.startsWith('/api/')) {
    if (!allowRate(`api:${ip}`, 180)) {
      rejectRate(res);
      return;
    }
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      ...SECURITY_HEADERS,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      'Content-Length': 0,
    });
    res.end();
    return;
  }

  if (pathname.startsWith('/api/admin/')) {
    if (!isLoopbackAdmin(req)) {
      sendJson(res, 403, { ok: false, error: 'forbidden' });
      return;
    }
    if (pathname === '/api/admin/players') {
      sendJson(res, 200, game.debugPlayers());
      return;
    }
    if (pathname === '/api/admin/bans') {
      sendJson(res, 200, { ok: true, ...bans });
      return;
    }
    if (pathname === '/api/admin/ban' && req.method === 'POST') {
      await handleJsonPost(req, res, async (body) => {
        const ip = String(body.ip || '').trim();
        if (!ip) return { status: 422, body: { ok: false, error: 'ip required' } };
        const seconds = Math.max(60, Math.min(31536000, Number(body.seconds) || 86400));
        banIp(ip, seconds, body.reason || 'manual');
        const kicked = game.kickIp(ip);
        return { body: { ok: true, ip, seconds, kicked } };
      });
      return;
    }
    if (pathname === '/api/admin/unban' && req.method === 'POST') {
      await handleJsonPost(req, res, async (body) => {
        if (body.all) {
          bans.ips = {};
          bans.accounts = {};
          saveBans();
          return { body: { ok: true, all: true } };
        }
        const ip = String(body.ip || '').trim();
        delete bans.ips[ip];
        if (body.account) delete bans.accounts[String(body.account)];
        saveBans();
        return { body: { ok: true, ip } };
      });
      return;
    }
    sendJson(res, 404, { ok: false, error: 'not found' });
    return;
  }

  if (pathname === '/api/health') {
    sendJson(res, 200, {
      ...game.health(),
      origin: {
        originRejects: pageStats.originRejects,
        refererRejects: pageStats.refererRejects,
        refererMissing: pageStats.refererMissing,
        refererOriginOnly: pageStats.refererOriginOnly,
        nulls: pageStats.nulls,
        lastKind: pageStats.lastKind,
        botRejects: botStats.rejects,
        challengeRejects: botStats.challengeRejects,
        accountRejects: botStats.accountRejects,
        lastUa: botStats.lastUa,
        lastOrigin: pageStats.lastOrigin,
        lastReferer: pageStats.lastReferer,
        lastAt: pageStats.lastAt,
      },
      bans: Object.keys(bans.ips).length + Object.keys(bans.accounts).length,
      node: process.version,
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    });
    return;
  }

  if (pathname === '/api/name-check') {
    if (!allowRate(`name:${ip}`, 60)) {
      rejectRate(res);
      return;
    }
    const name = url.searchParams.get('name') || '';
    sendJson(res, 200, { ok: true, available: !game.isNameTaken(name) });
    return;
  }

  if (pathname.startsWith('/api/toy/') && isBannedIp(ip)) {
    sendJson(res, 403, { ok: false, error: 'banned' });
    return;
  }

  if (pathname === '/api/toy/config') {
    if (!allowRate(`config:${ip}`, 60)) {
      rejectRate(res);
      return;
    }
    if (!pageAllowed(req)) {
      sendJson(res, 403, { ok: false, error: pageRejectReason() });
      return;
    }
    sendJson(res, 200, { ok: true, ...toyAuth.challenge(), toy: TOY_URL });
    return;
  }

  if (pathname === '/api/toy/selfcheck' && req.method === 'POST') {
    if (!pageAllowed(req) || !allowRate(`selfcheck:${ip}`, 30)) {
      sendJson(res, pageAllowed(req) ? 429 : 403, { ok: false, error: 'rejected' });
      return;
    }
    await handleJsonPost(req, res, async (body) => ({
      body: { ok: true, valid: toyAuth.validateSelfCheck(body.safeText) },
    }));
    return;
  }

  if (pathname === '/api/toy/session' && req.method === 'POST') {
    if (isBannedIp(ip)) {
      sendJson(res, 403, { ok: false, error: 'banned' });
      return;
    }
    if (!pageAllowed(req)) {
      sendJson(res, 403, { ok: false, error: pageRejectReason() });
      return;
    }
    if (!looksLikeBrowser(req)) {
      botStats.rejects++;
      botStats.lastUa = String(req.headers['user-agent'] || '').slice(0, 120);
      noteAbuse(ip);
      sendJson(res, 403, { ok: false, error: 'client rejected' });
      return;
    }
    if (!allowRate(`session:${ip}`, 10)) {
      rejectRate(res);
      return;
    }
    await handleJsonPost(req, res, async (body) => {
      // 访问密码：跳过 challenge、身份校验与单 IP 账号上限。
      const bypass = !!(body && typeof body.pass === 'string' && body.pass === ACCESS_PASS);

      let challengeOk = false;
      // 不再强制要求客户端先取 /api/toy/config：
      // 1) 带 pass 的老板号：直接跳过；
      // 2) 不带 challenge 的浏览器请求：服务器内部生成一次性 challenge 并立即消费，
      //    这样首次入场只需 1 次 POST 即可拿到 ticket（把 2 次 HTTP 压到 1 次）。
      if (bypass) {
        challengeOk = true;
      } else if (body && typeof body.challenge === 'string' && body.challenge) {
        challengeOk = toyAuth.consumeChallenge(body.challenge, body.jitter);
      } else {
        const generated = toyAuth.challenge();
        challengeOk = toyAuth.consumeChallenge(generated.challenge, generated.jitter);
      }

      // 必须先取过 challenge，且一次一用：直接 POST 的裸脚本会被挡。
      if (!challengeOk) {
        botStats.challengeRejects++;
        noteAbuse(ip);
        return { status: 422, body: { ok: false, error: 'challenge required' } };
      }
      const profile = body.profile || {};
      if (profile.safeText !== 'ok') {
        return { status: 422, body: { ok: false, error: 'input safety check failed' } };
      }
      // UID / 头像 校验：任何一项不过，对外只说「验证不通过」。
      if (bypass) {
        console.warn('[bluefish] 使用访问密码登录 ip=', ip);
      } else {
        const identity = await verifyIdentity(profile);
        if (!identity.ok) {
          botStats.accountRejects++;
          noteAbuse(ip);
          console.warn('[bluefish] 验证不通过 ip=', ip, 'reason=', identity.why);
          return { status: 401, body: { ok: false, error: VERIFY_FAIL } };
        }
      }
      const session = issueSession(toyAuth, profile, body.safeText, ip);
      if (!session) return { status: 401, body: { ok: false, error: VERIFY_FAIL } };
      if (!bypass && !trackAccount(ip, session.k)) {
        return { status: 429, body: { ok: false, error: '登录过于频繁，请稍后再试' } };
      }
      return {
        body: {
          ok: true,
          ticket: session.ticket,
          exp: session.exp,
          refresh: session.token,
          refreshMs: 60000,
        },
      };
    });
    return;
  }

  if (pathname === '/api/toy/refresh' && req.method === 'POST') {
    if (!pageAllowed(req)) {
      sendJson(res, 403, { ok: false, error: pageRejectReason() });
      return;
    }
    if (!allowRate(`refresh:${ip}`, 30)) {
      rejectRate(res);
      return;
    }
    await handleJsonPost(req, res, async (body) => {
      const issued = toyAuth.refresh(body.token);
      if (!issued) return { status: 401, body: { ok: false, error: 'refresh rejected' } };
      return { body: { ok: true, ticket: issued.ticket, exp: issued.exp } };
    });
    return;
  }

  if (pathname === '/api/config') {
    sendJson(res, 200, {
      name: '蓝色大肥鱼',
      toy: TOY_URL,
      auth: TICKET_REQUIRED ? 'ticket' : 'open',
      world: [3000, 2200],
      maxHumans: 32,
    });
    return;
  }

  if (pathname === '/ws') {
    res.writeHead(426, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end('Expected WebSocket upgrade');
    return;
  }

  // 不再提供前端页面：所有页面请求都跳到 B站 Toy。
  if (req.method === 'GET' || req.method === 'HEAD') {
    res.writeHead(302, {
      ...SECURITY_HEADERS,
      Location: TOY_URL,
      'Cache-Control': 'no-store',
      'Content-Length': 0,
    });
    res.end();
    return;
  }

  res.writeHead(405, {
    ...SECURITY_HEADERS,
    Allow: 'GET, POST, HEAD, OPTIONS',
    'Content-Type': 'text/plain; charset=utf-8',
  });
  res.end('Method Not Allowed');
}

server.on('upgrade', (req, socket, head) => {
  let pathname;
  try {
    pathname = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`).pathname;
  } catch (_) {
    socket.destroy();
    return;
  }
  if (pathname !== '/ws') {
    socket.destroy();
    return;
  }
  const ip = clientIp(req);
  if (isBannedIp(ip)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  if (!allowRate(`ws:${ip}`, 20) || (wsPerIp.get(ip) || 0) >= 6) {
    socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  if (!pageAllowed(req, { referer: 'off' })) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws._bfIp = ip;
    ws._bfUa = String(req.headers['user-agent'] || '');
    // 关掉 Nagle：小帧（输入、pong）立即发出，避免 40ms 级的合并延迟。
    try { socket.setNoDelay(true); } catch (_) { /* ignore */ }
    try { socket.setKeepAlive(true, 15000); } catch (_) { /* ignore */ }
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  ws.isAlive = true;
  const ip = ws._bfIp;
  if (ip) wsPerIp.set(ip, (wsPerIp.get(ip) || 0) + 1);
  ws.on('close', () => {
    if (!ip) return;
    const next = (wsPerIp.get(ip) || 1) - 1;
    if (next <= 0) wsPerIp.delete(ip);
    else wsPerIp.set(ip, next);
  });
  ws.on('pong', () => { ws.isAlive = true; });
  try {
    game.join(ws);
  } catch (err) {
    console.error('failed to join game', err);
    try { ws.close(1011, 'server error'); } catch (_) { /* ignore */ }
  }
});

wss.on('error', (err) => console.error('websocket server error', err));

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) { /* ignore */ }
  }
}, 30000);

server.listen(PORT, HOST, () => {
  console.log(`[bluefish] server listening on http://${HOST}:${PORT}`);
  console.log(`[bluefish] WebSocket endpoint: ws://${HOST}:${PORT}/ws`);
  console.log(`[bluefish] auth: ${TICKET_REQUIRED ? 'B站 Toy ticket required' : 'open (dev)'}`);
  console.log(`[bluefish] allowed origins: ${ORIGIN_EXACT.join(', ')}`);
  console.log(`[bluefish] page requests redirect to ${TOY_URL}`);
});

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`[bluefish] ${signal}, shutting down...`);
  clearInterval(heartbeat);
  game.shutdown();
  for (const ws of wss.clients) {
    try { ws.close(1001, 'server shutdown'); } catch (_) { /* ignore */ }
  }
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (err) => console.error('unhandledRejection', err));
process.on('uncaughtException', (err) => console.error('uncaughtException', err));
