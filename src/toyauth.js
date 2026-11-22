/**
 * B站 Toy 入场票据（ticket）与 60 秒续期令牌。
 *
 * 流程：
 * 1. 客户端先请求 GET /api/toy/config，拿到 challenge 与服务器公钥。
 * 2. 客户端在用户手势里调用 toy.getUserProfile()。
 * 3. 客户端用 profile 的字段（昵称、头像、toyOpenId）和 toy.checkInputSafety 的结果，
 *    按固定格式拼接字符串并用私钥签名，生成 ticket。
 * 4. WS hello 带上 ticket；服务器用公钥验签，通过后玩家才真正进入对局。
 * 5. 对局中每 60 秒用 refresh 令牌换新票据，过期令牌冻结并踢出。
 *
 * ticket 结构：
 *   { k, payload, sig }
 *   k       = sha256(toyOpenId).slice(0,43)，不暴露原始 toyOpenId
 *   payload = Buffer.from(JSON.stringify({v, n, av, a, iat, exp, j, challenge})).toString('base64url')
 *   sig     = ECDSA(sha256(canonical), 私钥).toString('base64url')
 *   canonical = `bluefish.toy.v1|${j}|${challenge}|${exp}|${k}`
 */

import crypto from 'node:crypto';

const SESSION_MS = 2 * 60 * 60 * 1000;
const JITTER_MAX = 8 * 60 * 1000;
const REFRESH_MS = 60 * 1000;
const REFRESH_TOKEN_MS = 120 * 1000;
const TICKET_BIND_MS = 90 * 1000;

const sha256 = (value) => crypto.createHash('sha256').update(value).digest();
const b64url = (buf) => Buffer.from(buf).toString('base64url');

function canonicalString(jitter, challenge, exp, k) {
  return `bluefish.toy.v1|${jitter}|${challenge}|${exp}|${k}`;
}

export class ToyAuth {
  constructor(options = {}) {
    if (!options.privateKeyPem || !options.publicKeyPem) {
      throw new Error('ToyAuth requires privateKeyPem and publicKeyPem');
    }
    this.privateKey = crypto.createPrivateKey(options.privateKeyPem);
    this.publicKey = crypto.createPublicKey(options.publicKeyPem);
    this.publicKeyPem = options.publicKeyPem;
    this.refreshSecret = options.refreshSecret || crypto.randomBytes(32);
    this.sessions = new Map();
    this.pending = new Map();
    this.usedRefresh = new Map();
    this.cleanupTimer = setInterval(() => this.cleanup(), 60 * 1000);
    this.cleanupTimer.unref?.();
  }

  challenge() {
    const challenge = crypto.randomBytes(16).toString('hex');
    const jitter = crypto.randomInt(0, 2147483647);
    this.pending.set(challenge, { at: Date.now(), jitter });
    if (this.pending.size > 2000) {
      const now = Date.now();
      for (const [key, value] of this.pending) {
        if (now - value.at > REFRESH_TOKEN_MS) this.pending.delete(key);
      }
    }
    return {
      challenge,
      jitter,
      pub: Buffer.from(this.publicKeyPem).toString('base64'),
      sessionMs: SESSION_MS,
      refreshMs: REFRESH_MS,
    };
  }

  /**
   * 单次消费 challenge：换票据前必须先拿过 /api/toy/config，
   * 且一次 challenge 只能用一次。挡住「直接 POST /api/toy/session」的裸脚本。
   */
  consumeChallenge(challenge, jitter) {
    if (typeof challenge !== 'string' || !challenge) return false;
    const info = this.pending.get(challenge);
    if (!info) return false;
    this.pending.delete(challenge);
    if (Date.now() - info.at > REFRESH_TOKEN_MS) return false;
    if (Number(jitter) !== info.jitter) return false;
    return true;
  }

  sign(payload) {
    const canonical = canonicalString(payload.j, payload.challenge, payload.exp, payload.k);
    return crypto.sign('sha256', Buffer.from(canonical), this.privateKey).toString('base64url');
  }

  verifySignature(ticket) {
    if (!ticket || typeof ticket !== 'object') return null;
    const { payload, sig } = ticket;
    if (typeof payload !== 'string' || typeof sig !== 'string') return null;
    let data;
    try {
      data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch (_) {
      return null;
    }
    if (!data || data.v !== 1) return null;
    if (typeof data.k !== 'string' || !data.k) return null;
    if (!Number.isFinite(data.exp) || !Number.isFinite(data.j)) return null;
    if (typeof data.challenge !== 'string' || !data.challenge) return null;
    const canonical = canonicalString(data.j, data.challenge, data.exp, data.k);
    let ok = false;
    try {
      ok = crypto.verify(
        'sha256',
        Buffer.from(canonical),
        this.publicKey,
        Buffer.from(sig, 'base64url'),
      );
    } catch (_) {
      ok = false;
    }
    return ok ? data : null;
  }

  async check(ticket) {
    const data = this.verifySignature(ticket);
    if (!data) return { ok: false, reason: 'bad signature' };
    const now = Date.now();
    if (!Number.isFinite(data.exp) || data.exp < now) return { ok: false, reason: 'expired' };
    if (data.j < 0 || data.j >= JITTER_MAX) return { ok: false, reason: 'bad jitter' };
    const pending = this.pending.get(data.challenge);
    if (pending) {
      if (now - pending.at > REFRESH_TOKEN_MS) {
        this.pending.delete(data.challenge);
        return { ok: false, reason: 'challenge expired' };
      }
      this.pending.delete(data.challenge);
    } else if (this.sessions.get(data.k)?.challenge !== data.challenge) {
      return { ok: false, reason: 'unknown challenge' };
    }
    if (typeof data.n !== 'string' || !data.n.trim()) return { ok: false, reason: 'no nickname' };
    if (typeof data.i !== 'string' || data.i.length < 4) return { ok: false, reason: 'no openid' };
    if (typeof data.a !== 'string') return { ok: false, reason: 'bad avatar' };
    if (data.j !== pending?.jitter && this.sessions.get(data.k)?.jitter !== data.j) {
      return { ok: false, reason: 'bad jitter' };
    }

    const session = {
      k: data.k,
      exp: data.exp,
      jitter: data.j,
      challenge: data.challenge,
      nickname: data.n,
      openId: data.i,
      boundAt: 0,
      playerId: null,
    };
    this.sessions.set(data.k, session);
    return { ok: true, sessionId: data.k, ip: session.ip || null };
  }

  bind(ticket, playerId) {
    try {
      const payload = JSON.parse(Buffer.from(ticket.payload, 'base64url').toString('utf8'));
      const session = this.sessions.get(payload.k);
      if (session && !session.playerId) {
        session.playerId = playerId;
        session.boundAt = Date.now();
      }
    } catch (_) { /* ignore */ }
  }

  async verify(payload) {
    const ticket = payload && payload.ticket;
    if (!ticket) return { ok: false, reason: 'no ticket' };
    const data = this.verifySignature(ticket);
    if (!data) return { ok: false, reason: 'bad signature' };
    const session = this.sessions.get(data.k);
    if (!session) return { ok: false, reason: 'unknown session' };
    if (data.exp !== session.exp || data.jitter !== session.jitter) {
      return { ok: false, reason: 'ticket mismatch' };
    }
    return { ok: true, k: data.k };
  }

  refresh(token) {
    if (typeof token !== 'string' || token.length < 16) return null;
    const session = this.sessions.get(token);
    const now = Date.now();
    if (!session || session.exp < now) return null;
    if (session.refreshedAt && now - session.refreshedAt < REFRESH_MS / 2) return null;
    if (this.usedRefresh.has(token)) return null;
    session.refreshedAt = now;
    return this.issue(session);
  }

  issue(session) {
    const now = Date.now();
    const exp = Math.min(now + JITTER_MAX, session.exp);
    const challenge = crypto.randomBytes(12).toString('hex');
    session.challenge = challenge;
    const payload = {
      v: 1,
      k: session.k,
      n: session.nickname,
      a: session.nickname,
      i: session.openId,
      j: session.jitter,
      challenge,
      iat: now,
      exp,
    };
    const raw = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return {
      ticket: { k: session.k, payload: raw, sig: this.sign({ ...payload, k: session.k }) },
      exp,
    };
  }

  validateSelfCheck(text) {
    const value = typeof text === 'string' ? text.trim() : '';
    if (value.length < 6) return false;
    const challenge = value.slice(0, 6);
    const info = this.pending.get(challenge);
    return !!info;
  }

  cleanup() {
    const now = Date.now();
    for (const [key, info] of this.pending) {
      if (now - info.at > REFRESH_TOKEN_MS) this.pending.delete(key);
    }
    for (const [key, session] of this.sessions) {
      if (session.exp < now - SESSION_MS) this.sessions.delete(key);
    }
  }
}

export function issueSession(toyAuth, profile, safeText, ip) {
  const openId = typeof profile?.toyOpenId === 'string' ? profile.toyOpenId : '';
  if (!openId) return null;
  const nickname = typeof profile?.nickname === 'string' ? profile.nickname : '';
  if (!nickname) return null;
  const seed = typeof safeText === 'string' ? safeText.trim().slice(0, 64) : '';
  const jitterSeed = sha256(`${openId}|${seed}|${nickname}`);
  const jitter = jitterSeed.readUInt32BE(0) % JITTER_MAX;
  const session = {
    k: b64url(sha256(openId)).slice(0, 43),
    exp: Date.now() + SESSION_MS,
    jitter,
    challenge: '',
    nickname,
    openId,
    ip: typeof ip === 'string' ? ip : null,
    boundAt: 0,
    playerId: null,
  };
  toyAuth.sessions.set(session.k, session);
  const issued = toyAuth.issue(session);
  return { ...issued, token: session.k };
}

export const TOY_AUTH_CONSTANTS = {
  SESSION_MS,
  JITTER_MAX,
  REFRESH_MS,
  REFRESH_TOKEN_MS,
  TICKET_BIND_MS,
};
