/**
 * 蓝色大肥鱼 — 服务器权威游戏核心
 * 真人多人深海吞噬、接触吞噬与巨型鱼追猎。
 *
 * 只提供 WebSocket 与 API，页面由 B站 Toy 提供。
 * 所有玩家都必须通过 B站 Toy 账号校验后签发的入场票据才能进入对局。
 */

const WORLD = { w: 3000, h: 2200 };

const CFG = {
  maxHumans: 32,
  maxPending: 8,
  tickMs: 1000 / 30,
  snapshotEvery: 2, // 15 Hz
  foodEvery: 12, // ~2.5 Hz, timer jitter compensated
  rosterEvery: 25, // ~1.2 Hz
  maxLevel: 30,
  growthPerLevel: 15,
  dashMul: 2.35,
  dashDur: 300,
  dashCd: 900,
  dashCost: 32,
  staminaRegen: 19,
  respawnMs: 3300,
  invulnMs: 3000,
  bossSize: 160,
  bossSpeed: 255,
};

const PLAYER_COLOR = '#4d6bfe';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const rand = (a, b) => a + Math.random() * (b - a);
const dist2 = (ax, ay, bx, by) => {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
};
const round1 = (v) => Math.round(v * 10) / 10;
const round3 = (v) => Math.round(v * 1000) / 1000;

function pointSegDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return dist2(px, py, ax, ay);
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1);
  return dist2(px, py, ax + dx * t, ay + dy * t);
}

function sweptTouch(ax, ay, ax2, ay2, bx, by, bx2, by2, radius) {
  const r2 = radius * radius;
  return pointSegDist2(ax, ay, bx, by, bx2, by2) <= r2
    || pointSegDist2(ax2, ay2, bx, by, bx2, by2) <= r2
    || pointSegDist2(bx, by, ax, ay, ax2, ay2) <= r2
    || pointSegDist2(bx2, by2, ax, ay, ax2, ay2) <= r2;
}

function sizeForLevel(level) {
  return 22 + level * 3.6;
}

function speedFor(level) {
  // 大鱼只比小鱼慢「一点点」：每级仅减 0.4，30 级仍保留约 96% 速度。
  return 208 - (level - 1) * 0.4;
}

function sanitizeName(raw, id) {
  if (typeof raw !== 'string') return `无名小鱼${id}`;
  const cleaned = Array.from(raw.replace(/[\u0000-\u001f\u007f<>`]/g, '').trim())
    .slice(0, 12)
    .join('');
  return cleaned || `无名小鱼${id}`;
}

function shortestAngle(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export class Game {
  constructor(options = {}) {
    this.players = new Map();
    this.foods = [];
    this.events = [];
    this.sockets = new Set();
    this.nextId = 1;
    this.nextFoodId = 1;
    this.tickCount = 0;
    this.lastTick = Date.now();
    this.startedAt = Date.now();
    this.emptySince = Date.now();
    this.loop = null;
    this.pairCooldown = new Map();
    this.bosses = [];
    this.nextBossId = 1;
    this.nextBossAt = 0;
    this.requireTicket = options.requireTicket !== false;
    this.ticketVerifier = options.ticketVerifier || null;
    this.initWorld();
  }

  /* ------------------------------------------------------------------ */
  /* 海域                                                                */
  /* ------------------------------------------------------------------ */

  initWorld() {
    this.foods = [];
    for (let i = 0; i < 185; i++) this.foods.push(this.makeFood(0));
    for (let i = 0; i < 8; i++) this.foods.push(this.makeFood(1));
  }

  makeFood(type) {
    const isPearl = type === 1;
    return {
      id: this.nextFoodId++,
      x: rand(70, WORLD.w - 70),
      y: rand(70, WORLD.h - 70),
      type: isPearl ? 1 : 0,
      r: isPearl ? 8 : rand(2.6, 6.2),
      active: true,
      respawnAt: 0,
      phase: Math.random() * Math.PI * 2,
    };
  }

  /* ------------------------------------------------------------------ */
  /* 玩家                                                                */
  /* ------------------------------------------------------------------ */

  randomSpawn(level, avoid = null) {
    const minDeathDist = 850;
    let best = null;
    let bestScore = -Infinity;
    for (let i = 0; i < 64; i++) {
      const x = rand(180, WORLD.w - 180);
      const y = rand(160, WORLD.h - 160);
      if (avoid && dist2(x, y, avoid.x, avoid.y) < minDeathDist * minDeathDist) continue;
      let minAny = Infinity;
      let minBig = Infinity;
      for (const p of this.players.values()) {
        if (!p.alive) continue;
        const d = Math.sqrt(dist2(x, y, p.x, p.y));
        if (d < minAny) minAny = d;
        if (p.level > level && d < minBig) minBig = d;
      }
      for (const boss of this.bosses) {
        const db = Math.sqrt(dist2(x, y, boss.x, boss.y));
        if (db < boss.size * 1.4) continue;
      }
      if (minBig > 470 && minAny > 150) return { x, y };
      const score = (minBig === Infinity ? 4000 : minBig * 2) + Math.min(400, minAny);
      if (score > bestScore) {
        bestScore = score;
        best = { x, y };
      }
    }
    if (avoid && best && dist2(best.x, best.y, avoid.x, avoid.y) < minDeathDist * minDeathDist) {
      best = null;
    }
    if (!best) {
      if (avoid) {
        const corners = [
          { x: 200, y: 180 }, { x: WORLD.w - 200, y: 180 },
          { x: 200, y: WORLD.h - 180 }, { x: WORLD.w - 200, y: WORLD.h - 180 },
        ];
        corners.sort((a, b) => dist2(b.x, b.y, avoid.x, avoid.y) - dist2(a.x, a.y, avoid.x, avoid.y));
        best = corners[0];
      } else {
        best = { x: rand(180, WORLD.w - 180), y: rand(160, WORLD.h - 160) };
      }
    }
    return best;
  }

  placeFish(p, avoid = null) {
    const pos = this.randomSpawn(p.level, avoid);
    p.x = pos.x;
    p.y = pos.y;
    p.prevX = pos.x;
    p.prevY = pos.y;
    p.vx = 0;
    p.vy = 0;
    p.angle = rand(0, Math.PI * 2);
    p.targetAngle = p.angle;
    p.moving = false;
    p.stamina = 100;
    p.dashUntil = 0;
    p.dashReadyAt = 0;
  }

  createPlayer(id, name, opts = {}) {
    const now = Date.now();
    const level = opts.level || 1;
    const p = {
      id,
      name,
      color: PLAYER_COLOR,
      level,
      eatSeconds: 0,
      bonusProgress: 0,
      lastBiteAt: 0,
      size: sizeForLevel(level),
      alive: true,
      respawnAt: 0,
      invulnUntil: now + (opts.invulnMs != null ? opts.invulnMs : CFG.invulnMs),
      lastInputAt: now,
      joinedAt: now,
      ws: null,
      msgWindow: 0,
      msgWindowAt: now,
      deathX: null,
      deathY: null,
      accountId: opts.accountId || null,
      ready: !this.requireTicket,
      expiredAt: opts.expiredAt || 0,
      nextStateAt: 0,
      nextRosterAt: 0,
      nextFoodAt: 0,
      lastFrozen: false,
      lastPingAt: 0,
    };
    this.placeFish(p);
    return p;
  }

  join(ws) {
    if (this.activePlayers() >= CFG.maxHumans || this.sockets.size >= CFG.maxHumans + CFG.maxPending) {
      try {
        ws.send(JSON.stringify({ t: 'full' }));
        ws.close(1013, 'ocean is full');
      } catch (_) { /* ignore */ }
      return;
    }

    const now = Date.now();
    if (this.sockets.size === 0) {
      this.bosses = [];
      this.nextBossAt = now + this.bossSpawnDelay();
    }

    const id = this.nextId++;
    const p = this.createPlayer(id, `等待验证${id}`, { invulnMs: 5000 });
    p.ws = ws;
    p.ip = ws._bfIp || null;
    p.ua = String(ws._bfUa || '').slice(0, 160);
    p.lastInputAt = now;
    this.players.set(id, p);
    this.sockets.add(ws);
    this.emptySince = 0;

    if (!this.bosses.length && this.nextBossAt) {
      const earlier = now + this.bossSpawnDelay();
      if (earlier < this.nextBossAt) this.nextBossAt = earlier;
    }

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      this.onMessage(p, data.toString());
    });
    ws.on('close', () => this.removePlayer(p, 'close'));
    ws.on('error', () => this.removePlayer(p, 'error'));

    this.send(ws, {
      t: 'w',
      id,
      world: [WORLD.w, WORLD.h],
      auth: this.requireTicket ? 'ticket' : 'open',
      cfg: {
        dashMul: CFG.dashMul,
        dashDur: CFG.dashDur,
        dashCd: CFG.dashCd,
        dashCost: CFG.dashCost,
        staminaRegen: CFG.staminaRegen,
        speedBase: 208,
        speedStep: 0.4,
        maxLevel: CFG.maxLevel,
        respawnMs: CFG.respawnMs,
        bossSize: CFG.bossSize,
      },
      now,
    });
    this.startLoop();
  }

  removePlayer(p, reason) {
    if (!this.players.has(p.id)) return;
    this.players.delete(p.id);
    if (p.ws) {
      this.sockets.delete(p.ws);
      try { p.ws.close(1000, 'bye'); } catch (_) { /* ignore */ }
    }
    this.events.push(['q', p.id]);
    this.broadcastRoster();
    if (this.sockets.size === 0) {
      this.emptySince = Date.now();
      this.bosses = [];
      this.nextBossAt = 0;
    }
  }

  isNameTaken(rawName, exceptId = null) {
    const key = sanitizeName(rawName, 0).toLocaleLowerCase();
    for (const p of this.players.values()) {
      if (p.id === exceptId) continue;
      if (p.name.toLocaleLowerCase() === key) return true;
    }
    return false;
  }

  onMessage(p, data) {
    if (typeof data !== 'string' || data.length > 4096) return;
    const now = Date.now();
    if (now - p.msgWindowAt > 1000) {
      p.msgWindowAt = now;
      p.msgWindow = 0;
    }
    p.msgWindow++;
    if (p.msgWindow > 80) return;

    let msg;
    try {
      msg = JSON.parse(data);
    } catch (_) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.t === 'hello') {
      this.onHello(p, msg, now);
      return;
    }

    if (!p.ready) return;

    if (msg.t === 'i') {
      const a = Number(msg.a);
      if (Number.isFinite(a)) {
        p.targetAngle = a;
        p.moving = msg.m === 1 || msg.m === true;
        p.lastInputAt = now;
      }
      return;
    }

    if (msg.t === 'd') {
      if (!p.alive) return;
      let a = Number(msg.a);
      if (!Number.isFinite(a)) a = p.targetAngle;
      this.tryDash(p, a, now);
      return;
    }

    if (msg.t === 'ping') {
      if (now - p.lastPingAt < 200) return;
      p.lastPingAt = now;
      this.send(p.ws, { t: 'pong', ts: msg.ts, now });
      return;
    }
  }

  async onHello(p, msg, now) {
    if (p.ready) return;
    if (!p.helloAt) p.helloAt = now;
    if (now - p.helloAt > 20000) {
      this.failAuth(p, 'auth timeout');
      return;
    }

    if (this.requireTicket) {
      const ticket = msg.ticket;
      if (!ticket || typeof ticket !== 'object' || !this.ticketVerifier) {
        this.failAuth(p, 'ticket required');
        return;
      }
      let verified;
      try {
        verified = await this.ticketVerifier.check(ticket);
      } catch (_) {
        verified = null;
      }
      if (!verified || verified.ok !== true) {
        this.failAuth(p, 'ticket rejected');
        return;
      }
      if (!this.players.has(p.id)) return;

      // 票据与申领时的 IP 绑定：换个 IP 复用票据直接拒绝。
      if (verified.ip && p.ip && verified.ip !== p.ip) {
        this.failAuth(p, 'ticket ip mismatch');
        return;
      }

      if (verified.sessionId) this.ticketVerifier.bind(ticket, p.id);
      p.accountId = ticket.k || verified.sessionId || null;

      // 同一个 B站账号只能有一个在线连接，避免脚本多开。
      if (p.accountId) {
        for (const other of this.players.values()) {
          if (other.id !== p.id && other.ready && other.accountId === p.accountId) {
            this.failAuth(p, '该B站账号已经在海里');
            return;
          }
        }
      }
    }

    const name = sanitizeName(msg.name, p.id);
    if (this.isNameTaken(name, p.id)) {
      this.send(p.ws, { t: 'nameTaken', name });
      try { p.ws.close(1008, 'name taken'); } catch (_) { /* ignore */ }
      this.removePlayer(p, 'name taken');
      return;
    }
    const requestedLevel = Number(msg.level);
    if (Number.isFinite(requestedLevel)) {
      const lv = clamp(Math.floor(requestedLevel), 1, CFG.maxLevel);
      if (lv > p.level) {
        p.level = lv;
        p.size = sizeForLevel(lv);
      }
    }
    const before = p.name;
    p.name = name;
    p.ready = true;
    this.send(p.ws, { t: 'r', pl: this.rosterList() });
    this.send(p.ws, this.foodMessage());
    this.send(p.ws, this.stateMessage(now));
    if (before !== name) this.broadcastRoster();
  }

  failAuth(p, reason, detail) {
    // 服务端日志留一份原因，方便排查「空场 + 验证不通过」到底是哪一环。
    console.warn('[bluefish] 入场失败 id=', p.id, 'reason=', detail || reason, 'ua=', String(p.ua || '').slice(0, 60));
    this.send(p.ws, this.requireTicket
      ? { t: 'auth', ok: 0, reason: detail || reason }
      : { t: 'auth', ok: 0, reason });
    try { p.ws.close(1008, 'auth failed'); } catch (_) { /* ignore */ }
    this.removePlayer(p, 'auth failed');
  }

  send(ws, obj) {
    if (!ws || ws.readyState !== ws.OPEN) return;
    try {
      if (ws.bufferedAmount > 1024 * 512) return;
      ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj));
    } catch (_) { /* ignore */ }
  }

  broadcast(obj) {
    const raw = JSON.stringify(obj);
    for (const p of this.players.values()) {
      if (!p.ready) continue;
      this.send(p.ws, raw);
    }
  }

  rosterList() {
    return [...this.players.values()]
      .filter((p) => p.ready)
      .map((p) => ({
        id: p.id,
        n: p.name,
        c: p.color,
        l: p.level,
        a: p.alive ? 1 : 0,
      }));
  }

  broadcastRoster() {
    this.broadcast({ t: 'r', pl: this.rosterList() });
  }

  activePlayers() {
    let n = 0;
    for (const p of this.players.values()) if (p.ready) n++;
    return n;
  }

  /* ------------------------------------------------------------------ */
  /* 模拟主循环                                                          */
  /* ------------------------------------------------------------------ */

  startLoop() {
    if (this.loop) return;
    this.lastTick = Date.now();
    this.loop = setInterval(() => {
      try {
        this.tick();
      } catch (err) {
        console.error('tick failed', err);
      }
    }, CFG.tickMs);
    // 状态包独立于 30Hz 模拟，稳定 20Hz，避免 tick 抖动导致客户端一顿一顿。
    this.snapshotTimer = setInterval(() => {
      if (this.activePlayers() === 0) return;
      this.broadcast(this.stateMessage(Date.now()));
    }, 40);
  }

  stopLoop() {
    if (this.loop) {
      clearInterval(this.loop);
      this.loop = null;
    }
    if (this.snapshotTimer) {
      clearInterval(this.snapshotTimer);
      this.snapshotTimer = null;
    }
  }

  tick() {
    const now = Date.now();
    if (this.sockets.size === 0) {
      if (!this.emptySince) this.emptySince = now;
      this.bosses = [];
      this.nextBossAt = 0;
      if (now - this.emptySince > 45000) {
        this.stopLoop();
        return;
      }
    }

    // 未完成 B站票据校验的连接不能长期占用坑位。
    for (const p of this.players.values()) {
      if (!p.ready && now - p.joinedAt > 18000) {
        this.failAuth(p, 'auth timeout');
      }
    }
    const dt = clamp((now - this.lastTick) / 1000, 0, 0.08) || CFG.tickMs / 1000;
    this.lastTick = now;
    this.tickCount++;

    for (const p of this.players.values()) {
      if (!p.ready) continue;
      if (p.expiredAt && now > p.expiredAt) {
        if (!p.lastFrozen) {
          p.lastFrozen = true;
          p.moving = false;
          p.vx = 0;
          p.vy = 0;
        }
      } else if (p.lastFrozen) {
        p.lastFrozen = false;
      }
    }

    this.moveFish(now, dt);
    this.updateGrowth(now, dt);
    this.updateBosses(now, dt);
    this.eatFood(now);
    this.resolveCombat(now);
    this.respawnDead(now);
    this.foodTimers(now);
    this.flushEvents();

    if (this.tickCount % CFG.foodEvery === 0) {
      this.broadcast(this.foodMessage());
    }
    if (this.tickCount % CFG.rosterEvery === 0) {
      this.broadcastRoster();
    }
    if (this.tickCount % 600 === 0) {
      this.cleanup();
    }
  }

  flushEvents() {
    if (!this.events.length) return;
    const ev = this.events.length > 80 ? this.events.slice(-80) : this.events;
    this.events = [];
    this.broadcast({ t: 'e', ev });
  }

  moveFish(now, dt) {
    for (const p of this.players.values()) {
      if (!p.ready || !p.alive) continue;
      p.prevX = p.x;
      p.prevY = p.y;

      if (now - p.lastInputAt > 1400) p.moving = false;

      const maxSpeed = speedFor(p.level);
      const dashing = now < p.dashUntil;

      if (dashing) {
        const sp = maxSpeed * CFG.dashMul;
        const a = Number.isFinite(p.dashAngle) ? p.dashAngle : p.angle;
        p.vx = Math.cos(a) * sp;
        p.vy = Math.sin(a) * sp;
        p.angle = a;
      } else {
        const want = p.moving ? maxSpeed : 0;
        const tx = Math.cos(p.targetAngle) * want;
        const ty = Math.sin(p.targetAngle) * want;
        const k = Math.min(1, dt * (p.moving ? 8.5 : 11));
        p.vx += (tx - p.vx) * k;
        p.vy += (ty - p.vy) * k;
        p.angle += shortestAngle(p.angle, p.targetAngle) * Math.min(1, dt * 12);
      }

      p.x += p.vx * dt;
      p.y += p.vy * dt;

      const margin = p.size + 12;
      if (p.x < margin) { p.x = margin; p.vx = Math.abs(p.vx) * 0.2; }
      if (p.x > WORLD.w - margin) { p.x = WORLD.w - margin; p.vx = -Math.abs(p.vx) * 0.2; }
      if (p.y < margin) { p.y = margin; p.vy = Math.abs(p.vy) * 0.2; }
      if (p.y > WORLD.h - margin) { p.y = WORLD.h - margin; p.vy = -Math.abs(p.vy) * 0.2; }

      p.stamina = Math.min(100, p.stamina + CFG.staminaRegen * dt);
      p.size = sizeForLevel(p.level);
    }
  }

  /* ------------------------------------------------------------------ */
  /* 巨型鱼追猎                                                          */
  /* ------------------------------------------------------------------ */

  desiredBossCount() {
    return Math.max(1, Math.ceil(this.activePlayers() / 5));
  }

  bossSpawnDelay() {
    const n = this.activePlayers();
    let base;
    if (n <= 5) base = 15000;
    else if (n <= 20) base = 15000 - ((n - 5) / 15) * 7000;
    else base = 4000;
    return clamp(base + rand(-3000, 3000), 1000, 60000);
  }

  spawnBoss(now) {
    const alive = [...this.players.values()].filter((p) => p.ready && p.alive);
    if (!alive.length) return false;

    const edge = Math.floor(rand(0, 4));
    const m = 110;
    let x;
    let y;
    if (edge === 0) {
      x = m; y = rand(240, WORLD.h - 240);
    } else if (edge === 1) {
      x = WORLD.w - m; y = rand(240, WORLD.h - 240);
    } else if (edge === 2) {
      x = rand(240, WORLD.w - 240); y = m;
    } else {
      x = rand(240, WORLD.w - 240); y = WORLD.h - m;
    }

    let target = null;
    let targetD = Infinity;
    for (const p of alive) {
      const d = dist2(x, y, p.x, p.y);
      if (d < targetD) { targetD = d; target = p; }
    }

    const angle = target
      ? Math.atan2(target.y - y, target.x - x) + rand(-0.16, 0.16)
      : rand(0, Math.PI * 2);

    const boss = {
      id: this.nextBossId++,
      x,
      y,
      angle,
      size: CFG.bossSize,
      speed: CFG.bossSpeed,
      targetId: target ? target.id : null,
      targetSince: now,
      spawnedAt: now,
      switchAt: now + rand(5000, 10000),
      locked: false,
      thinkAt: 0,
      turnAt: now + rand(700, 1200),
    };
    this.bosses.push(boss);
    this.events.push(['G', Math.round(x), Math.round(y), Math.round(CFG.bossSize), boss.id]);
    return true;
  }

  endBoss(boss, now) {
    const i = this.bosses.indexOf(boss);
    if (i < 0) return;
    this.bosses.splice(i, 1);
    this.events.push(['X', Math.round(boss.x), Math.round(boss.y), boss.id]);
    this.nextBossAt = now + this.bossSpawnDelay();
  }

  updateBosses(now, dt) {
    if (this.activePlayers() === 0) {
      this.bosses = [];
      this.nextBossAt = 0;
      return;
    }

    const desired = this.desiredBossCount();

    while (this.bosses.length > desired) {
      const boss = this.bosses.pop();
      this.events.push(['X', Math.round(boss.x), Math.round(boss.y), boss.id]);
    }

    if (this.bosses.length < desired) {
      if (!this.nextBossAt) this.nextBossAt = now + this.bossSpawnDelay();
      if (now >= this.nextBossAt) {
        this.spawnBoss(now);
        this.nextBossAt = this.bosses.length < desired ? now + this.bossSpawnDelay() : 0;
      }
    } else {
      this.nextBossAt = 0;
    }

    const alive = [...this.players.values()].filter((p) => p.ready && p.alive);
    if (!alive.length) {
      for (const boss of this.bosses) {
        this.events.push(['X', Math.round(boss.x), Math.round(boss.y), boss.id]);
      }
      this.bosses = [];
      this.nextBossAt = now + this.bossSpawnDelay();
      return;
    }

    for (let i = this.bosses.length - 1; i >= 0; i--) {
      const boss = this.bosses[i];
      const ate = this.updateBoss(boss, now, dt);
      if (ate) this.endBoss(boss, now);
    }

    if (![...this.players.values()].some((p) => p.ready && p.alive)) {
      for (const boss of this.bosses) {
        this.events.push(['X', Math.round(boss.x), Math.round(boss.y), boss.id]);
      }
      this.bosses = [];
      this.nextBossAt = now + this.bossSpawnDelay();
    }
  }

  updateBoss(boss, now, dt) {
    for (const p of this.players.values()) {
      if (!p.ready || !p.alive || now < p.invulnUntil) continue;
      const rr = boss.size * 0.9 + p.size * 0.9;
      if (dist2(boss.x, boss.y, p.x, p.y) < rr * rr) {
        this.killPlayer(null, p, now, { boss: true });
        return true;
      }
    }

    const alive = [...this.players.values()].filter((p) => p.ready && p.alive);
    if (!alive.length) return false;

    if (boss.targetId != null && now - (boss.targetSince || now) >= 15000) {
      const candidates = alive.filter((p) => p.id !== boss.targetId);
      if (!candidates.length) return 'giveup';
      let next = null;
      let nextD = Infinity;
      for (const p of candidates) {
        const d = dist2(boss.x, boss.y, p.x, p.y);
        if (d < nextD) { nextD = d; next = p; }
      }
      boss.targetId = next.id;
      boss.locked = false;
      boss.switchAt = now + rand(5000, 10000);
      boss.turnAt = 0;
      boss.targetSince = now;
    }

    const previousTarget = boss.targetId;

    if (now >= boss.thinkAt) {
      boss.thinkAt = now + 250;

      let nearest = null;
      let nearestD = Infinity;
      for (const p of alive) {
        const d = dist2(boss.x, boss.y, p.x, p.y);
        if (d < nearestD) { nearestD = d; nearest = p; }
      }

      if (nearest && nearestD < 260 * 260) {
        if (!boss.locked || boss.targetId !== nearest.id) {
          boss.targetId = nearest.id;
          boss.locked = true;
          boss.turnAt = 0;
        }
        boss.switchAt = now + rand(5000, 10000);
      } else if (boss.locked) {
        const lockedTarget = this.players.get(boss.targetId);
        if (!lockedTarget || !lockedTarget.alive) {
          boss.locked = false;
          boss.targetId = null;
        }
      }

      if (!boss.locked) {
        const target = this.players.get(boss.targetId);
        const needNew = !target || !target.alive || now >= boss.switchAt;
        if (needNew) {
          if (alive.length <= 1) {
            boss.targetId = alive[0].id;
          } else {
            const candidates = alive.filter((p) => !target || p.id !== target.id);
            const pool = candidates.length ? candidates : alive;
            boss.targetId = pool[Math.floor(Math.random() * pool.length)].id;
          }
          boss.switchAt = now + rand(5000, 10000);
          boss.turnAt = 0;
        }
      }
    }

    if (now >= boss.turnAt) {
      const target = this.players.get(boss.targetId);
      if (target && target.alive) {
        const lead = 0.12;
        boss.angle = Math.atan2(
          target.y + target.vy * lead - boss.y,
          target.x + target.vx * lead - boss.x,
        ) + rand(-0.07, 0.07);
      } else {
        boss.angle += rand(-0.85, 0.85);
      }
      boss.turnAt = now + rand(700, 1300);
    }

    if (boss.targetId !== previousTarget) boss.targetSince = now;

    boss.x += Math.cos(boss.angle) * boss.speed * dt;
    boss.y += Math.sin(boss.angle) * boss.speed * dt;

    const margin = boss.size * 0.6 + 12;
    if (boss.x < margin) { boss.x = margin; boss.angle = Math.PI - boss.angle; }
    if (boss.x > WORLD.w - margin) { boss.x = WORLD.w - margin; boss.angle = Math.PI - boss.angle; }
    if (boss.y < margin) { boss.y = margin; boss.angle = -boss.angle; }
    if (boss.y > WORLD.h - margin) { boss.y = WORLD.h - margin; boss.angle = -boss.angle; }
    return false;
  }

  /* ------------------------------------------------------------------ */
  /* 食物 / 成长 / 冲刺                                                  */
  /* ------------------------------------------------------------------ */

  eatFood(now) {
    for (const p of this.players.values()) {
      if (!p.ready || !p.alive) continue;
      const reach = p.size * 0.72 + 7;
      for (const f of this.foods) {
        if (!f.active) continue;
        const rr = reach + f.r;
        if (dist2(p.x, p.y, f.x, f.y) < rr * rr) {
          f.active = false;
          f.respawnAt = now + rand(8000, 18000);
          p.lastBiteAt = now;
          if (this.hasHumanNear(f.x, f.y, 1100)) {
            this.events.push(['f', Math.round(f.x), Math.round(f.y), f.type, 0]);
          }
        }
      }
    }
  }

  updateGrowth(now, dt) {
    for (const p of this.players.values()) {
      if (!p.ready || !p.alive) continue;
      if (p.lastBiteAt && now - p.lastBiteAt <= 1800) {
        p.eatSeconds += dt;
        while (p.eatSeconds >= CFG.growthPerLevel && p.level < CFG.maxLevel) {
          p.eatSeconds -= CFG.growthPerLevel;
          p.level++;
          p.size = sizeForLevel(p.level);
          this.events.push(['l', p.id, p.level]);
        }
        if (p.level >= CFG.maxLevel) p.eatSeconds = 0;
      } else if (p.eatSeconds > 0) {
        p.eatSeconds = Math.max(0, p.eatSeconds - dt * 0.5);
      }
    }
  }

  applyLevelBonus(p, amount) {
    p.bonusProgress += amount;
    while (p.bonusProgress >= 1 && p.level < CFG.maxLevel) {
      p.bonusProgress -= 1;
      p.level++;
      p.size = sizeForLevel(p.level);
      this.events.push(['l', p.id, p.level]);
    }
    if (p.level >= CFG.maxLevel) p.bonusProgress = 0;
  }

  tryDash(p, angle, now) {
    if (!p.ready || !p.alive) return false;
    if (now < p.dashReadyAt) return false;
    if (p.stamina < CFG.dashCost) return false;
    const maxSpeed = speedFor(p.level);
    p.stamina -= CFG.dashCost;
    p.dashUntil = now + CFG.dashDur;
    p.dashReadyAt = now + CFG.dashCd;
    p.dashAngle = angle;
    p.angle = angle;
    p.targetAngle = angle;
    p.vx = Math.cos(angle) * maxSpeed * CFG.dashMul;
    p.vy = Math.sin(angle) * maxSpeed * CFG.dashMul;
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* 接触吞噬                                                            */
  /* ------------------------------------------------------------------ */

  resolveCombat(now) {
    const list = [...this.players.values()].filter((p) => p.ready && p.alive);
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (!b.alive) continue;
        if (now < a.invulnUntil || now < b.invulnUntil) continue;

        const d2 = dist2(a.x, a.y, b.x, b.y);
        const touch = (a.size + b.size) * 0.98 + 5;
        const hit = d2 <= touch * touch
          || sweptTouch(a.prevX, a.prevY, a.x, a.y, b.prevX, b.prevY, b.x, b.y, touch);
        if (!hit) continue;

        const key = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
        if ((this.pairCooldown.get(key) || 0) > now) continue;

        let eater;
        let victim;
        if (a.level > b.level) {
          eater = a;
          victim = b;
        } else if (b.level > a.level) {
          eater = b;
          victim = a;
        } else {
          eater = Math.random() < 0.5 ? a : b;
          victim = eater === a ? b : a;
        }

        this.killPlayer(eater, victim, now, { eaten: true });
        this.pairCooldown.set(key, now + 1100);
      }
    }
  }

  killPlayer(killer, victim, now, flags = {}) {
    if (!victim.alive) return;
    const vx = victim.x;
    const vy = victim.y;
    const boss = !!flags.boss;
    const victimLevel = victim.level;

    victim.alive = false;
    victim.respawnAt = now + CFG.respawnMs;
    victim.deathX = vx;
    victim.deathY = vy;
    victim.vx = 0;
    victim.vy = 0;
    victim.stamina = Math.max(0, victim.stamina);
    if (victim.level >= 10) {
      victim.level = Math.max(1, victim.level - 2);
    } else if (victim.level >= 4) {
      victim.level = Math.max(1, victim.level - 1);
    }
    victim.eatSeconds = 0;
    victim.lastBiteAt = 0;
    victim.size = sizeForLevel(victim.level);

    if (killer) {
      this.applyLevelBonus(killer, victimLevel * 0.1);
    }

    this.events.push([
      'k', killer ? killer.id : -1, victim.id,
      Math.round(vx), Math.round(vy),
      0, boss ? 1 : 0,
    ]);
  }

  respawnDead(now) {
    for (const p of this.players.values()) {
      if (!p.ready || p.alive || now < p.respawnAt) continue;
      p.alive = true;
      p.eatSeconds = 0;
      p.lastBiteAt = 0;
      p.size = sizeForLevel(p.level);
      const avoid = p.deathX != null ? { x: p.deathX, y: p.deathY } : null;
      this.placeFish(p, avoid);
      p.invulnUntil = now + CFG.invulnMs;
      this.events.push(['r', p.id]);
    }
  }

  foodTimers(now) {
    for (const f of this.foods) {
      if (f.active || now < f.respawnAt) continue;
      f.active = true;
      f.x = rand(70, WORLD.w - 70);
      f.y = rand(70, WORLD.h - 70);
      f.phase = Math.random() * Math.PI * 2;
    }
  }

  hasHumanNear(x, y, r) {
    const r2 = r * r;
    for (const p of this.players.values()) {
      if (!p.ready) continue;
      if (dist2(x, y, p.x, p.y) < r2) return true;
    }
    return false;
  }

  cleanup() {
    this.tickCount = this.tickCount || 0;
  }

  /* ------------------------------------------------------------------ */
  /* 消息                                                                */
  /* ------------------------------------------------------------------ */

  stateMessage(now) {
    const players = [];
    for (const p of this.players.values()) {
      if (!p.ready) continue;
      players.push([
        p.id,
        round1(p.x),
        round1(p.y),
        round3(p.angle),
        p.level,
        round1(p.size),
        now < p.dashUntil ? 1 : 0,
        p.alive ? 1 : 0,
        now < p.invulnUntil ? 1 : 0,
        Math.round(p.stamina),
        p.alive ? 0 : Math.max(0, Math.round(p.respawnAt - now)),
        round1(p.vx),
        round1(p.vy),
      ]);
    }
    const bs = this.bosses.map((boss) => [
      boss.id,
      round1(boss.x),
      round1(boss.y),
      round3(boss.angle),
      round1(boss.size),
      1,
      round1(Math.cos(boss.angle) * boss.speed),
      round1(Math.sin(boss.angle) * boss.speed),
    ]);
    const ev = [];
    return { t: 's', now, p: players, bs, ev };
  }

  foodMessage() {
    const foods = [];
    for (const f of this.foods) {
      if (!f.active) continue;
      foods.push([f.id, round1(f.x), round1(f.y), f.type, round1(f.r), round3(f.phase)]);
    }
    return { t: 'f', f: foods, now: Date.now() };
  }

  health() {
    return {
      ok: true,
      auth: this.requireTicket ? 'ticket' : 'open',
      humans: this.activePlayers(),
      waiting: this.players.size - this.activePlayers(),
      boss: this.bosses.length > 0,
      bosses: this.bosses.length,
      foods: this.foods.filter((f) => f.active).length,
      tick: this.tickCount,
      uptime: Date.now() - this.startedAt,
    };
  }

  /* 仅本机可访问：用于排查「谁进来了」。 */
  debugPlayers() {
    const now = Date.now();
    return {
      ok: true,
      count: this.players.size,
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        level: p.level,
        ready: !!p.ready,
        alive: !!p.alive,
        account: p.accountId ? String(p.accountId).slice(0, 8) : null,
        ip: p.ip || null,
        ua: p.ua || '',
        ageSec: Math.round((now - p.joinedAt) / 1000),
      })),
    };
  }

  /* 封禁时把已经在线的同 IP / 同账号踢下线。 */
  kickIp(ip, reason = 'banned') {
    let n = 0;
    for (const p of [...this.players.values()]) {
      if (p.ip !== ip) continue;
      n++;
      try { p.ws?.close(4003, reason); } catch (_) { /* ignore */ }
      this.removePlayer(p, reason);
    }
    return n;
  }

  shutdown() {
    this.stopLoop();
    for (const p of this.players.values()) {
      try { p.ws?.close(1001, 'server shutdown'); } catch (_) { /* ignore */ }
    }
    this.players.clear();
    this.sockets.clear();
  }
}
