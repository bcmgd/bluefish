/**
 * 蓝色大肥鱼 — Cloudflare Worker + Durable Object
 * 真人多人深海吞噬游戏。没有常规 AI 鱼，只有周期性出现的巨型鱼事件。
 */

const WORLD = { w: 3000, h: 2200 };

const CFG = {
  maxHumans: 32,
  tickMs: 1000 / 30,
  snapshotEvery: 2, // 15 Hz
  foodEvery: 15, // 2 Hz
  rosterEvery: 30, // 1 Hz
  maxLevel: 10,
  dashMul: 2.35,
  dashDur: 300,
  dashCd: 900,
  dashCost: 32,
  staminaRegen: 19,
  respawnMs: 3300,
  invulnMs: 3000,
  bossFirstDelayMs: 15000,
  bossGapMinMs: 26000,
  bossGapMaxMs: 38000,
  bossDurationMs: 10000,
  bossSize: 108,
  bossSpeed: 350,
};

const LEVEL_XP = [0, 28, 75, 145, 245, 380, 560, 790, 1080, 1450];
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

function levelFromXp(xp) {
  let level = 1;
  while (level < CFG.maxLevel && xp >= LEVEL_XP[level]) level++;
  return level;
}

function xpFloor(level) {
  return LEVEL_XP[clamp(level, 1, CFG.maxLevel) - 1];
}

function xpCeil(level) {
  return level < CFG.maxLevel ? LEVEL_XP[level] : LEVEL_XP[CFG.maxLevel - 1];
}

function sizeFor(level, xp) {
  const floor = xpFloor(level);
  const ceil = xpCeil(level);
  const frac = level >= CFG.maxLevel
    ? 0.62
    : clamp((xp - floor) / Math.max(1, ceil - floor), 0, 1);
  return 22 + level * 3.9 + frac * 2;
}

function ratingFor(level, xp) {
  const floor = xpFloor(level);
  const ceil = xpCeil(level);
  const frac = level >= CFG.maxLevel
    ? 1
    : clamp((xp - floor) / Math.max(1, ceil - floor), 0, 1);
  return level * 100 + Math.floor(frac * 99);
}

function speedFor(level) {
  return 207 - level * 6.1;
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

export class Ocean {
  constructor(state, env) {
    this.state = state;
    this.env = env;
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
    this.boss = null;
    this.nextBossAt = 0;
    this.initWorld();
  }

  /* ------------------------------------------------------------------ */
  /* world                                                              */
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
      xp: isPearl ? 26 : 1,
      active: true,
      respawnAt: 0,
      phase: Math.random() * Math.PI * 2,
    };
  }

  randomSpawn(level) {
    let best = null;
    let bestScore = -Infinity;
    for (let i = 0; i < 32; i++) {
      const x = rand(180, WORLD.w - 180);
      const y = rand(160, WORLD.h - 160);
      let minAny = Infinity;
      let minBig = Infinity;
      for (const p of this.players.values()) {
        if (!p.alive) continue;
        const d = Math.sqrt(dist2(x, y, p.x, p.y));
        if (d < minAny) minAny = d;
        if (p.level > level && d < minBig) minBig = d;
      }
      if (this.boss) {
        const db = Math.sqrt(dist2(x, y, this.boss.x, this.boss.y));
        if (db < this.boss.size * 2.2) continue;
      }
      if (minBig > 470 && minAny > 150) return { x, y };
      const score = (minBig === Infinity ? 4000 : minBig * 2) + Math.min(400, minAny);
      if (score > bestScore) {
        bestScore = score;
        best = { x, y };
      }
    }
    return best || { x: rand(180, WORLD.w - 180), y: rand(160, WORLD.h - 160) };
  }

  placeFish(p) {
    const pos = this.randomSpawn(p.level);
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

  /* ------------------------------------------------------------------ */
  /* players                                                            */
  /* ------------------------------------------------------------------ */

  createPlayer(id, name, opts = {}) {
    const now = Date.now();
    const level = opts.level || 1;
    const xp = opts.xp != null ? opts.xp : xpFloor(level);
    const p = {
      id,
      name,
      color: PLAYER_COLOR,
      level,
      xp,
      size: sizeFor(level, xp),
      kills: 0,
      deaths: 0,
      alive: true,
      respawnAt: 0,
      invulnUntil: now + (opts.invulnMs != null ? opts.invulnMs : CFG.invulnMs),
      lastInputAt: now,
      joinedAt: now,
      ws: null,
      msgWindow: 0,
      msgWindowAt: now,
    };
    this.placeFish(p);
    return p;
  }

  handleWebSocket(request) {
    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    let humans = 0;
    for (const p of this.players.values()) if (p.ws) humans++;

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();

    if (humans >= CFG.maxHumans) {
      try {
        server.send(JSON.stringify({ t: 'full' }));
        server.close(1013, 'ocean is full');
      } catch (_) { /* ignore */ }
      return new Response(null, { status: 101, webSocket: client });
    }

    const now = Date.now();
    if (humans === 0) {
      this.boss = null;
      this.nextBossAt = now + CFG.bossFirstDelayMs;
    }

    const id = this.nextId++;
    const p = this.createPlayer(id, `深海访客${id}`, {
      invulnMs: 5000,
    });
    p.ws = server;
    p.lastInputAt = now;
    this.players.set(id, p);
    this.sockets.add(server);
    this.emptySince = 0;

    server.addEventListener('message', (event) => this.onMessage(p, event.data));
    server.addEventListener('close', () => this.removePlayer(p, 'close'));
    server.addEventListener('error', () => this.removePlayer(p, 'error'));

    this.send(server, {
      t: 'w',
      id,
      world: [WORLD.w, WORLD.h],
      cfg: {
        dashMul: CFG.dashMul,
        dashDur: CFG.dashDur,
        dashCd: CFG.dashCd,
        dashCost: CFG.dashCost,
        staminaRegen: CFG.staminaRegen,
        speedBase: 207,
        speedStep: 6.1,
        maxLevel: CFG.maxLevel,
        levels: LEVEL_XP,
        respawnMs: CFG.respawnMs,
        bossDurationMs: CFG.bossDurationMs,
        bossSize: CFG.bossSize,
      },
      now,
    });
    this.send(server, { t: 'r', pl: this.rosterList() });
    this.send(server, this.foodMessage());
    this.send(server, this.stateMessage(now));

    this.broadcastRoster();
    this.startLoop();
    return new Response(null, { status: 101, webSocket: client });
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
      this.boss = null;
      this.nextBossAt = 0;
    }
  }

  onMessage(p, data) {
    if (typeof data !== 'string' || data.length > 4096) return;
    const now = Date.now();
    if (now - p.msgWindowAt > 1000) {
      p.msgWindowAt = now;
      p.msgWindow = 0;
    }
    p.msgWindow++;
    if (p.msgWindow > 100) return;

    let msg;
    try {
      msg = JSON.parse(data);
    } catch (_) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.t === 'hello') {
      const name = sanitizeName(msg.name, p.id);
      if (name !== p.name) {
        p.name = name;
        this.broadcastRoster();
      }
      return;
    }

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
      this.send(p.ws, { t: 'pong', ts: msg.ts, now });
    }
  }

  send(ws, obj) {
    if (!ws || ws.readyState !== 1) return;
    try {
      if (ws.bufferedAmount > 1024 * 512) return;
      ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj));
    } catch (_) { /* ignore */ }
  }

  broadcast(obj) {
    const raw = JSON.stringify(obj);
    for (const p of this.players.values()) this.send(p.ws, raw);
  }

  rosterList() {
    return [...this.players.values()].map((p) => ({
      id: p.id,
      n: p.name,
      c: p.color,
      b: 0,
      l: p.level,
      r: ratingFor(p.level, p.xp),
      k: p.kills,
      d: p.deaths,
      a: p.alive ? 1 : 0,
    }));
  }

  broadcastRoster() {
    this.broadcast({ t: 'r', pl: this.rosterList() });
  }

  /* ------------------------------------------------------------------ */
  /* simulation                                                         */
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
  }

  stopLoop() {
    if (this.loop) {
      clearInterval(this.loop);
      this.loop = null;
    }
  }

  tick() {
    const now = Date.now();
    if (this.sockets.size === 0) {
      if (!this.emptySince) this.emptySince = now;
      this.boss = null;
      this.nextBossAt = 0;
      if (now - this.emptySince > 45000) {
        this.stopLoop();
        return;
      }
    }
    const dt = clamp((now - this.lastTick) / 1000, 0, 0.08) || CFG.tickMs / 1000;
    this.lastTick = now;
    this.tickCount++;

    this.moveFish(now, dt);
    this.updateBoss(now, dt);
    this.eatFood(now);
    this.resolveCombat(now);
    this.respawnDead(now);
    this.foodTimers(now);

    if (this.tickCount % CFG.snapshotEvery === 0) {
      this.broadcast(this.stateMessage(now));
    }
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

  moveFish(now, dt) {
    for (const p of this.players.values()) {
      if (!p.alive) continue;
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
      p.size = sizeFor(p.level, p.xp);
    }
  }

  /* ------------------------------------------------------------------ */
  /* giant fish event                                                   */
  /* ------------------------------------------------------------------ */

  spawnBoss(now) {
    const alive = [...this.players.values()].filter((p) => p.alive);
    if (!alive.length) {
      this.nextBossAt = now + 5000;
      return;
    }

    const edge = Math.floor(rand(0, 4));
    const m = 110;
    let x;
    let y;
    let baseAngle;
    if (edge === 0) {
      x = m; y = rand(240, WORLD.h - 240); baseAngle = 0;
    } else if (edge === 1) {
      x = WORLD.w - m; y = rand(240, WORLD.h - 240); baseAngle = Math.PI;
    } else if (edge === 2) {
      x = rand(240, WORLD.w - 240); y = m; baseAngle = Math.PI / 2;
    } else {
      x = rand(240, WORLD.w - 240); y = WORLD.h - m; baseAngle = -Math.PI / 2;
    }

    let angle = baseAngle + rand(-0.35, 0.35);
    const target = alive.sort((a, b) => b.size - a.size)[0];
    if (target) {
      angle = Math.atan2(target.y - y, target.x - x) + rand(-0.16, 0.16);
    }

    this.boss = {
      x,
      y,
      angle,
      size: CFG.bossSize,
      speed: CFG.bossSpeed,
      targetId: target ? target.id : null,
      spawnedAt: now,
      despawnAt: now + CFG.bossDurationMs,
      turnAt: now + rand(700, 1200),
    };
    this.nextBossAt = 0;
    this.events.push(['G', Math.round(x), Math.round(y), Math.round(CFG.bossSize)]);
  }

  updateBoss(now, dt) {
    if (this.sockets.size === 0) {
      this.boss = null;
      this.nextBossAt = 0;
      return;
    }

    if (!this.boss) {
      if (!this.nextBossAt) this.nextBossAt = now + CFG.bossFirstDelayMs;
      if (now >= this.nextBossAt) this.spawnBoss(now);
      return;
    }

    const boss = this.boss;
    if (now >= boss.despawnAt) {
      this.events.push(['X', Math.round(boss.x), Math.round(boss.y)]);
      this.boss = null;
      this.nextBossAt = now + rand(CFG.bossGapMinMs, CFG.bossGapMaxMs);
      return;
    }

    if (now >= boss.turnAt) {
      let target = this.players.get(boss.targetId);
      if (!target || !target.alive) {
        let best = null;
        let bestD = Infinity;
        for (const p of this.players.values()) {
          if (!p.alive) continue;
          const d = dist2(boss.x, boss.y, p.x, p.y);
          if (d < bestD) { bestD = d; best = p; }
        }
        target = best;
        boss.targetId = target ? target.id : null;
      }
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

    boss.x += Math.cos(boss.angle) * boss.speed * dt;
    boss.y += Math.sin(boss.angle) * boss.speed * dt;

    const margin = boss.size + 12;
    if (boss.x < margin) { boss.x = margin; boss.angle = Math.PI - boss.angle; }
    if (boss.x > WORLD.w - margin) { boss.x = WORLD.w - margin; boss.angle = Math.PI - boss.angle; }
    if (boss.y < margin) { boss.y = margin; boss.angle = -boss.angle; }
    if (boss.y > WORLD.h - margin) { boss.y = WORLD.h - margin; boss.angle = -boss.angle; }

    for (const p of this.players.values()) {
      if (!p.alive || now < p.invulnUntil) continue;
      const rr = boss.size * 0.68 + p.size * 0.85;
      if (dist2(boss.x, boss.y, p.x, p.y) < rr * rr) {
        this.killPlayer(null, p, now, { boss: true });
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* food / growth / dash                                               */
  /* ------------------------------------------------------------------ */

  eatFood(now) {
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const reach = p.size * 0.72 + 7;
      for (const f of this.foods) {
        if (!f.active) continue;
        const rr = reach + f.r;
        if (dist2(p.x, p.y, f.x, f.y) < rr * rr) {
          f.active = false;
          f.respawnAt = now + rand(8000, 18000);
          this.gainXp(p, f.xp, now);
          if (this.hasHumanNear(f.x, f.y, 1100)) {
            this.events.push(['f', Math.round(f.x), Math.round(f.y), f.type, f.xp]);
          }
        }
      }
    }
  }

  gainXp(p, amount, now) {
    if (!p.alive || amount <= 0) return;
    const before = p.level;
    p.xp = Math.min(LEVEL_XP[CFG.maxLevel - 1] + 600, p.xp + amount);
    p.level = levelFromXp(p.xp);
    p.size = sizeFor(p.level, p.xp);
    if (p.level > before) {
      this.events.push(['l', p.id, p.level]);
    }
  }

  tryDash(p, angle, now) {
    if (!p.alive) return false;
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
  /* contact eating                                                     */
  /* ------------------------------------------------------------------ */

  resolveCombat(now) {
    const list = [...this.players.values()].filter((p) => p.alive);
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

        const diff = a.size - b.size;
        if (Math.abs(diff) <= 0.8) {
          this.bounce(a, b);
          this.pairCooldown.set(key, now + 700);
          continue;
        }

        const eater = diff > 0 ? a : b;
        const victim = diff > 0 ? b : a;
        this.killPlayer(eater, victim, now, { eaten: true });
        this.pairCooldown.set(key, now + 1100);
      }
    }
  }

  bounce(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    const nx = dx / d;
    const ny = dy / d;
    a.vx -= nx * 90;
    a.vy -= ny * 90;
    b.vx += nx * 90;
    b.vy += ny * 90;
  }

  killPlayer(killer, victim, now, flags = {}) {
    if (!victim.alive) return;
    const vx = victim.x;
    const vy = victim.y;
    const boss = !!flags.boss;
    const reward = boss ? 0 : 20 + victim.level * 10 + Math.min(50, Math.floor(victim.xp * 0.03));

    victim.alive = false;
    victim.deaths++;
    victim.respawnAt = now + CFG.respawnMs;
    victim.vx = 0;
    victim.vy = 0;
    victim.stamina = Math.max(0, victim.stamina);
    victim.xp = Math.floor(victim.xp * 0.5);
    victim.level = levelFromXp(victim.xp);
    victim.size = sizeFor(victim.level, victim.xp);

    if (killer) {
      killer.kills++;
      this.gainXp(killer, reward, now);
    }

    this.events.push([
      'k', killer ? killer.id : -1, victim.id,
      Math.round(vx), Math.round(vy),
      reward, boss ? 1 : 0,
    ]);
  }

  respawnDead(now) {
    for (const p of this.players.values()) {
      if (p.alive || now < p.respawnAt) continue;
      p.alive = true;
      p.invulnUntil = now + CFG.invulnMs;
      p.level = levelFromXp(p.xp);
      p.size = sizeFor(p.level, p.xp);
      this.placeFish(p);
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
      if (dist2(x, y, p.x, p.y) < r2) return true;
    }
    return false;
  }

  cleanup() {
    const now = Date.now();
    for (const [key, until] of this.pairCooldown) {
      if (until < now - 5000) this.pairCooldown.delete(key);
    }
  }

  /* ------------------------------------------------------------------ */
  /* messages                                                           */
  /* ------------------------------------------------------------------ */

  stateMessage(now) {
    const players = [];
    for (const p of this.players.values()) {
      players.push([
        p.id,
        round1(p.x),
        round1(p.y),
        round3(p.angle),
        p.level,
        Math.round(p.xp),
        round1(p.size),
        now < p.dashUntil ? 1 : 0,
        p.alive ? 1 : 0,
        now < p.invulnUntil ? 1 : 0,
        p.kills,
        Math.round(p.stamina),
        p.alive ? 0 : Math.max(0, Math.round(p.respawnAt - now)),
        ratingFor(p.level, p.xp),
        round1(p.vx),
        round1(p.vy),
      ]);
    }
    const b = this.boss ? [
      round1(this.boss.x),
      round1(this.boss.y),
      round3(this.boss.angle),
      round1(this.boss.size),
      Math.max(0, Math.round(this.boss.despawnAt - now)),
      1,
      round1(Math.cos(this.boss.angle) * this.boss.speed),
      round1(Math.sin(this.boss.angle) * this.boss.speed),
    ] : null;
    const ev = this.events.length > 80 ? this.events.slice(-80) : this.events;
    this.events = [];
    return { t: 's', now, p: players, b, ev };
  }

  foodMessage() {
    const foods = [];
    for (const f of this.foods) {
      if (!f.active) continue;
      foods.push([f.id, round1(f.x), round1(f.y), f.type, round1(f.r), round3(f.phase)]);
    }
    return { t: 'f', f: foods, now: Date.now() };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/health' || url.pathname === '/api/health') {
      let humans = 0;
      for (const p of this.players.values()) if (p.ws) humans++;
      return Response.json({
        ok: true,
        humans,
        boss: !!this.boss,
        bossTtl: this.boss ? Math.max(0, Math.round((this.boss.despawnAt - Date.now()) / 1000)) : 0,
        foods: this.foods.filter((f) => f.active).length,
        tick: this.tickCount,
        uptime: Date.now() - this.startedAt,
      });
    }
    return this.handleWebSocket(request);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const id = env.OCEAN.idFromName('bluefish-main-v4');
    const stub = env.OCEAN.get(id);

    if (url.pathname === '/ws') {
      if (request.method !== 'GET') {
        return new Response('Method Not Allowed', { status: 405 });
      }
      return stub.fetch(request);
    }

    if (url.pathname === '/api/health') {
      return stub.fetch(request);
    }

    if (url.pathname === '/api/config') {
      return Response.json({
        name: '蓝色大肥鱼',
        world: [WORLD.w, WORLD.h],
        maxHumans: CFG.maxHumans,
        bossEvery: CFG.bossFirstDelayMs,
        bossDuration: CFG.bossDurationMs,
      });
    }

    return env.ASSETS.fetch(request);
  },
};
