/* 蓝色大肥鱼 — 客户端 */
'use strict';

const $ = (id) => document.getElementById(id);
const TAU = Math.PI * 2;
const FISH_SRC = 'fish.svg';
const BOSS_SRC = 'harness-fish.svg';
const RICE_SRC = 'rice.png';
const SERVER_BASE = 'https://bluefish.greenac.top';
const WS_URL = 'wss://bluefish.greenac.top/ws';
const BOSS_COLOR = '#ff6464';
const NAME_POOL = [
  '蓝莓气泡', '胖头小蓝', '深海咕噜', '蓝鳍一闪', '海盐团子',
  '小蓝鲸', '胖胖鱼', '蓝波波', '咕噜噜', '深海汤圆',
];
const DEFAULT_WORLD = { w: 3600, h: 2600 };

const canvas = $('ocean');
const ctx = canvas.getContext('2d', { alpha: false });
const mini = $('minimap');
const mctx = mini.getContext('2d');

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
const shortest = (from, to) => {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function facingTarget(angle, mirrorNow) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  if (Math.abs(cos) >= Math.abs(sin)) {
    return { horizontal: true, mirror: cos >= 0, rot: 0 };
  }
  return {
    horizontal: false,
    mirror: mirrorNow,
    rot: sin < 0
      ? (mirrorNow ? -Math.PI / 2 : Math.PI / 2)
      : (mirrorNow ? Math.PI / 2 : -Math.PI / 2),
  };
}

function updateVisualFacing(entity, angle, dt) {
  const target = facingTarget(angle, entity.visMirror === true);
  if (!entity.facingInit) {
    entity.visMirror = target.mirror;
    entity.visRot = target.rot;
    entity.facingInit = true;
    return;
  }
  if (target.horizontal) entity.visMirror = target.mirror;
  entity.visRot += shortest(entity.visRot, target.rot) * Math.min(1, dt * 8);
}

const S = {
  mode: 'menu',
  isMobile: false,
  toyProfile: null,
  toyResumeLevel: 1,
  toyStore: null,
  ticket: null,
  refreshToken: null,
  ticketExp: 0,
  ticketTimer: 0,
  sentLevel: 1,
  lastHudLevel: 0,
  w: innerWidth,
  h: innerHeight,
  dpr: Math.min(2, devicePixelRatio || 1),
  time: 0,
  lastFrame: performance.now(),

  ws: null,
  connected: false,
  connecting: false,
  manualClose: false,
  blocked: false,
  reconnectAttempts: 0,
  reconnectTimer: null,
  selfId: null,
  name: '',
  world: { ...DEFAULT_WORLD },
  cfg: {
    dashMul: 2.35, dashDur: 300, dashCd: 900, dashCost: 32, staminaRegen: 19,
    speedBase: 208, speedStep: 0.4, maxLevel: 30,
    respawnMs: 3300,
  },
  serverOffset: 0,
  lastStateAt: 0,

  players: new Map(),
  roster: new Map(),
  nameCache: new Map(),
  foods: new Map(),
  bosses: new Map(),
  feed: [],
  feedDirty: true,
  effects: [],
  demoFish: [],
  bubbles: [],
  patches: [],
  screenSpecks: [],

  cam: { x: DEFAULT_WORLD.w / 2, y: DEFAULT_WORLD.h / 2, zoom: 1, shake: 0, sx: 0, sy: 0 },
  mouse: {
    x: innerWidth / 2 + 180, y: innerHeight / 2, has: false, inside: true,
    down: false, downAt: 0, downX: 0, downY: 0, pointerId: null, touch: false,
  },
  input: { angle: 0, moving: false },
  joy: { active: false, pointerId: null, x: 0, y: 0, mag: 0 },
  pred: {
    x: 0, y: 0, vx: 0, vy: 0, angle: 0, level: 1, size: 20,
    stamina: 100, dashUntil: 0, dashAngle: 0, lastDash: 0, localDashAt: 0,
    alive: true, init: false,
  },
  death: { until: 0, duration: 3300, killer: '一条大鱼', boss: false, visible: false },
  modalOpen: false,
  skin: 'deepseek',
  skinUnlocked: false,
  isAuthor: false,           // 当前用户是不是 UP主 本人
  skins: new Map(),          // id -> 'human' | 'deepseek'（其他玩家的皮肤）
  ping: 0,
  pingSentAt: 0,
  pingSamples: [],
  fps: 60,
  uiTimer: 0,
  boardTimer: 0,
  miniTimer: 0,
  mouseMoveAt: 0,
  sound: localStorage.getItem('bluefish_sound') !== '0',
  audio: null,
  lastEatSound: 0,
  toastTimer: null,
};

let spriteReady = false;
let spriteBase = null;
let bossSpriteReady = false;
let bossSpriteBase = null;
let riceImg = null;
let riceReady = false;
const tintCache = new Map();
const bossTintCache = new Map();
let cyanOrb = null;
let goldOrb = null;

/* ------------------------------------------------------------------ */
/* 资源                                                                */
/* ------------------------------------------------------------------ */

function setupSprite() {
  const img = new Image();
  img.decoding = 'async';
  img.src = FISH_SRC;
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.drawImage(img, 0, 0, 512, 512);
    spriteBase = c;
    spriteReady = true;
    cyanOrb = makeOrb('rgba(117, 241, 255, 1)', 'rgba(77, 166, 255, 0.5)');
    goldOrb = makeOrb('rgba(255, 233, 164, 1)', 'rgba(255, 166, 66, 0.55)');
  };

  const rice = new Image();
  rice.decoding = 'async';
  rice.src = RICE_SRC;
  rice.onload = () => { riceImg = rice; riceReady = true; };

  const bossImg = new Image();
  bossImg.decoding = 'async';
  bossImg.src = BOSS_SRC;
  bossImg.onload = () => {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.drawImage(bossImg, 0, 0, 512, 512);
    bossSpriteBase = c;
    bossSpriteReady = true;
  };
}

function tintFrom(base, color, cache) {
  if (!base) return null;
  const key = color || '#4d6bfe';
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const g = c.getContext('2d');
  g.drawImage(base, 0, 0);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = key;
  g.fillRect(0, 0, 512, 512);
  cache.set(key, c);
  return c;
}

function tinted(color) {
  return tintFrom(spriteBase, color, tintCache);
}

function bossTinted(color = BOSS_COLOR) {
  return tintFrom(bossSpriteBase || spriteBase, color, bossTintCache);
}

function makeOrb(core, edge) {
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 96;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(48, 48, 0, 48, 48, 48);
  grad.addColorStop(0, core);
  grad.addColorStop(0.15, core);
  grad.addColorStop(0.4, edge);
  grad.addColorStop(1, 'rgba(20, 80, 140, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 96, 96);
  return c;
}

function randomName() {
  return NAME_POOL[Math.floor(Math.random() * NAME_POOL.length)];
}

/* ------------------------------------------------------------------ */
/* 皮肤                                                                */
/* ------------------------------------------------------------------ */

const SKIN_FRAME_MS = 120;            // 一帧 120ms
const SKIN_KEY = 'bluefish_skin';
const SKIN_UNLOCK_KEY = 'bluefish_skin_unlocked';
const HUMAN_AUTHOR_MID = '3493293134448747';
const DEMO_BVID = 'BV17P1xzvEZH';
const DEMO_URL = `https://www.bilibili.com/video/${DEMO_BVID}/`;
const HUMAN_AUTHOR_NAME = '绿色的AC';

const SKINS = [
  {
    id: 'deepseek',
    name: 'DeepSeek 原版',
    note: '初始皮肤 · 深海蓝色大肥鱼',
    needsFollow: false,
  },
  {
    id: 'human',
    name: '鲸鱼娘',            // 普通玩家看到的名字
    nameForAuthor: '拟人',     // UP主本人看到的名字
    note: '会游泳的小人 · 连续播放动画',
    needsFollow: true,
    // 原图面朝左：朝右时整体左右镜像（渲染时统一处理）
    // 只用游泳帧：冲刺也不换成奔跑造型，从头到尾都是这一组。
    sets: {
      swim: ['x/opt/swim_01.webp', 'x/opt/swim_02.webp', 'x/opt/swim_03.webp',
        'x/opt/swim_04.webp', 'x/opt/swim_05.webp', 'x/opt/swim_06.webp'],
    },
  },
];

const SKINS_BY_ID = new Map(SKINS.map((s) => [s.id, s]));

/* 拟人皮肤的图片缓存：{ swim: Image[] } */
const skinImages = new Map();
const skinLoading = new Map();

function skinById(id) {
  return SKINS_BY_ID.get(id) || SKINS[0];
}

/* 同一个皮肤两套叫法：UP主本人看到「拟人」，其他玩家看到「鲸鱼娘」。 */
function skinDisplayName(skin) {
  const s = skin || SKINS[0];
  return S.isAuthor && s.nameForAuthor ? s.nameForAuthor : s.name;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`皮肤素材加载失败：${src}`));
    img.src = src;
  });
}

/* 只加载被选中的皮肤；拟人版共 14 帧，合计约 480KB。 */
function ensureSkinImages(id) {
  const skin = skinById(id);
  if (!skin.sets) return Promise.resolve(null);
  if (skinImages.has(id)) return Promise.resolve(skinImages.get(id));
  if (skinLoading.has(id)) return skinLoading.get(id);
  const job = Promise.all(Object.keys(skin.sets).map((set) => (
    Promise.all(skin.sets[set].map(loadImage)).then((imgs) => [set, imgs])
  ))).then((pairs) => {
    const out = {};
    for (const [set, imgs] of pairs) out[set] = imgs;
    skinImages.set(id, out);
    skinLoading.delete(id);
    return out;
  }).catch((err) => {
    skinLoading.delete(id);
    throw err;
  });
  skinLoading.set(id, job);
  return job;
}

function skinFrameAt(images, base, elapsedMs) {
  if (!images || !images.length) return null;
  const speed = base || SKIN_FRAME_MS;
  const idx = Math.floor(elapsedMs / speed) % images.length;
  return images[idx];
}

function currentSkinId() {
  return S.skin === 'human' ? 'human' : 'deepseek';
}

function applySkinClass() {
  document.body.classList.toggle('skin-human', currentSkinId() === 'human');
}

async function equipSkin(id, opts = {}) {
  const skin = skinById(id);
  if (skin.needsFollow && !S.skinUnlocked) {
    // 作者本人（昵称 + 头像都对得上）直接开放，不做关注检测。
    if (await isAuthorAccount()) {
      await unlockHumanSkin({ silent: true });
    } else {
      openFollowModal('auto');
      return false;
    }
  }
  S.skin = skin.id;
  localStorage.setItem(SKIN_KEY, skin.id);
  applySkinClass();
  syncSkinToServer();
  saveSkinStateCloud();
  renderSkinList();
  if (skin.sets) {
    ensureSkinImages(skin.id).catch(() => {
      showToast('皮肤素材加载失败，已切回原版', true);
      S.skin = 'deepseek';
      localStorage.setItem(SKIN_KEY, 'deepseek');
      applySkinClass();
      syncSkinToServer();
      renderSkinList();
    });
  }
  if (opts.toast !== false) {
    showToast(skin.id === 'human' ? `已换上${skinDisplayName(skin)}皮肤` : '已换回 DeepSeek 原版', false);
  }
  return true;
}

/* 换肤后立刻同步给服务器，这样别人也能看到你的新皮肤。 */
function syncSkinToServer() {
  if (S.connected && S.ws && S.ws.readyState === 1) {
    send({ t: 'skin', s: currentSkinId() });
  }
}

function loadSkinStateLocal() {
  try {
    S.skin = localStorage.getItem(SKIN_KEY) === 'human' ? 'human' : 'deepseek';
    S.skinUnlocked = localStorage.getItem(SKIN_UNLOCK_KEY) === '1';
  } catch (_) {
    S.skin = 'deepseek';
    S.skinUnlocked = false;
  }
  applySkinClass();
}

/* 云端记住「已解锁 + 当前皮肤」，换设备也不用重新关注。 */
async function loadSkinStateCloud() {
  if (!window.toy || typeof toy.getCloudStorage !== 'function') return;
  try {
    const ok = typeof toy.isSupport === 'function' ? await toy.isSupport('getCloudStorage') : true;
    if (!ok) return;
    const data = await toy.getCloudStorage(['skinState']);
    const raw = data && data.skinState;
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.unlocked === true) {
      S.skinUnlocked = true;
      try { localStorage.setItem(SKIN_UNLOCK_KEY, '1'); } catch (_) { /* ignore */ }
    }
    if (parsed && parsed.skin === 'human' && S.skinUnlocked && S.skin !== 'human') {
      S.skin = 'human';
      localStorage.setItem(SKIN_KEY, 'human');
      applySkinClass();
      ensureSkinImages('human').catch(() => {});
    }
  } catch (_) { /* 云端读不到就用本地状态 */ }
}

function saveSkinStateCloud() {
  if (!window.toy || typeof toy.setCloudStorage !== 'function') return;
  try {
    toy.setCloudStorage({
      skinState: JSON.stringify({ unlocked: S.skinUnlocked === true, skin: currentSkinId() }),
    }).catch(() => {});
  } catch (_) { /* ignore */ }
}

/* ---------------- 作者本人识别 ---------------- */

let authorProfileCache = null;
let authorProfileTried = false;

function normalizeNick(value) {
  return String(value || '').replace(/\s+/g, '').toLowerCase();
}

async function fetchAuthorProfile() {
  if (authorProfileTried) return authorProfileCache;
  authorProfileTried = true;
  if (!window.toy || typeof toy.getAuthorProfile !== 'function') return null;
  try {
    if (typeof toy.isSupport === 'function') {
      const ok = await toy.isSupport('getAuthorProfile');
      if (!ok) return null;
    }
    const res = await toy.getAuthorProfile();
    if (res && res.status === 'ok' && res.data) authorProfileCache = res.data;
  } catch (_) { /* 查不到就当不是作者 */ }
  return authorProfileCache;
}

async function currentProfileLoose() {
  if (S.toyProfile && S.toyProfile.nickname) return S.toyProfile;
  if (!window.toy || typeof toy.getUserProfile !== 'function') return null;
  try {
    const p = await toy.getUserProfile();
    if (p && p.nickname) {
      S.toyProfile = p;
      return p;
    }
  } catch (_) { /* ignore */ }
  return null;
}

/*
 * 判断当前用户是不是 UP主本人。
 * SDK 不返回 UID/MID，只能用「昵称一致 + 头像一致」来认：
 * 昵称必须等于作者昵称；作者头像拿得到时还要求头像完全相同。
 * 这只用于给作者本人免检测，不作为鉴权边界。
 */
async function isAuthorAccount(profile) {
  const author = await fetchAuthorProfile();
  if (!author || !author.nickname) return false;
  const me = profile || await currentProfileLoose();
  if (!me || !me.nickname) return false;
  if (normalizeNick(me.nickname) !== normalizeNick(author.nickname)) return false;
  if (author.avatar && me.avatar) return String(author.avatar) === String(me.avatar);
  return true;
}

/* 只算一次，结果缓存到 S.isAuthor；面板/标题都读这个值。 */
async function refreshAuthorStatus(force) {
  if (S.authorChecked && !force) return S.isAuthor;
  const ok = await isAuthorAccount();
  S.isAuthor = ok;
  S.authorChecked = true;
  return ok;
}

async function checkFollowState() {
  if (!window.toy || typeof toy.getAuthorRelation !== 'function') return 'unsupported';
  try {
    if (typeof toy.isSupport === 'function') {
      const ok = await toy.isSupport('getAuthorRelation');
      if (!ok) return 'unsupported';
    }
    const res = await toy.getAuthorRelation();
    if (!res || res.status !== 'ok' || !res.data) return 'unavailable';
    return res.data.isFollowing ? 'following' : 'not-following';
  } catch (_) {
    return 'unavailable';
  }
}

async function unlockHumanSkin(opts = {}) {
  S.skinUnlocked = true;
  try { localStorage.setItem(SKIN_UNLOCK_KEY, '1'); } catch (_) { /* ignore */ }
  saveSkinStateCloud();
  await equipSkin('human', { toast: false });
  renderSkinList();
}

function setUnlockRow(which, state, note) {
  const row = which === 'follow' ? $('unlockFollowRow') : $('unlockLikeRow');
  const mark = which === 'follow' ? $('unlockFollowMark') : $('unlockLikeMark');
  const noteEl = which === 'follow' ? $('unlockFollowNote') : $('unlockLikeNote');
  const done = state === 'yes';
  row.classList.toggle('done', done);
  if (state === 'yes') mark.textContent = '✓';
  else if (state === 'no') mark.textContent = '!';
  else mark.textContent = '…';
  if (noteEl) noteEl.textContent = note;
}

function setUnlockBadge(text, kind) {
  const el = $('followState');
  el.textContent = text;
  el.className = `follow-state ${kind}`;
}

function openFollowModal(stage) {
  $('followTitle').textContent = `${skinDisplayName(skinById('human'))}皮肤`;
  $('followModal').classList.remove('hide');
  if (stage === 'auto') { runUnlockCheck(); return; }
  if (stage === 'checking') { setUnlockBadge('正在检测…', 'checking'); return; }
}

async function runUnlockCheck() {
  setUnlockBadge('正在检测…', 'checking');
  setUnlockRow('follow', 'checking', '检测中…');
  setUnlockRow('like', 'checking', '检测中…');
  $('followHint').textContent = '正在核对关注和点赞状态…';

  const [follow, like] = await Promise.all([checkFollowCondition(), checkLikeCondition()]);

  setUnlockRow('follow',
    follow,
    follow === 'yes' ? '已关注' : follow === 'no' ? `还没关注 @${HUMAN_AUTHOR_NAME}` : '没查成，请稍后再试');
  setUnlockRow('like',
    like,
    like === 'yes' ? '已点赞演示视频' : like === 'no' ? '还没点赞演示视频' : '没查成，请稍后再试');

  if (follow === 'yes' && like === 'yes') {
    await unlockHumanSkin({ silent: true });
    setUnlockBadge('已解锁', 'good');
    $('followHint').textContent = '两项都已完成，皮肤永久解锁，以后换皮肤不再检测。';
    showToast(`已解锁${skinDisplayName(skinById('human'))}皮肤`, true);
    return true;
  }

  if (follow === 'unknown' && like === 'unknown') {
    setUnlockBadge('无法检测', 'bad');
    $('followHint').textContent = '当前环境读不到关注/点赞状态，请从 B站 App 或 B站 网页版打开本 Toy。';
  } else {
    setUnlockBadge('还差一步', 'bad');
    $('followHint').textContent = '两项都完成后点「两项都完成了」，通过后永久解锁。';
  }
  return false;
}

async function checkFollowCondition() {
  const state = await checkFollowState();
  if (state === 'following') return 'yes';
  if (state === 'not-following') return 'no';
  return 'unknown';
}

async function checkLikeCondition() {
  if (!window.toy || typeof toy.getVideoUserActions !== 'function') return 'unknown';
  if (!(await toySupports('getVideoUserActions'))) return 'unknown';
  try {
    const res = await toy.getVideoUserActions({ videos: [{ bvid: DEMO_BVID }] });
    const item = res && Array.isArray(res.items) ? res.items[0] : null;
    if (!item || item.status !== 'ok') return 'unknown';
    return item.liked ? 'yes' : 'no';
  } catch (_) {
    return 'unknown';
  }
}

function openAuthorSpace() {
  const url = `https://space.bilibili.com/${HUMAN_AUTHOR_MID}`;
  if (window.toy && typeof toy.navigate === 'function') {
    Promise.resolve()
      .then(() => toy.navigate({ type: 'space', id: HUMAN_AUTHOR_MID }))
      .catch(() => { try { window.open(url, '_blank'); } catch (_) { /* ignore */ } });
    return;
  }
  try { window.open(url, '_blank'); } catch (_) { /* ignore */ }
}

function openDemoVideo() {
  if (window.toy && typeof toy.navigate === 'function') {
    Promise.resolve()
      .then(() => toy.navigate({ type: 'video', id: DEMO_BVID }))
      .catch(() => { try { window.open(DEMO_URL, '_blank'); } catch (_) { /* ignore */ } });
    return;
  }
  try { window.open(DEMO_URL, '_blank'); } catch (_) { /* ignore */ }
}

/* ---------------- 皮肤面板 ---------------- */

/*
 * 点「更换」：作者本人直接开放（不弹窗、不检测），其他人才走关注检测。
 */
async function requestHumanSkin() {
  if (S.skinUnlocked) {
    await equipSkin('human');
    return;
  }
  if (await isAuthorAccount()) {
    await unlockHumanSkin({ silent: true });
    showToast(`已识别为 UP主@${HUMAN_AUTHOR_NAME} 本人，直接开放`, false);
    return;
  }
  openFollowModal('auto');
}

let skinPreviewTimer = 0;

function renderSkinList() {
  const list = $('skinList');
  if (!list) return;
  list.innerHTML = '';
  for (const skin of SKINS) {
    const equipped = currentSkinId() === skin.id;
    const locked = skin.needsFollow && !S.skinUnlocked;

    const card = document.createElement('div');
    card.className = `skin-item${equipped ? ' equipped' : ''}`;

    const stage = document.createElement('div');
    stage.className = 'skin-stage';
    const img = document.createElement('img');
    img.alt = skinDisplayName(skin);
    img.className = 'skin-preview';
    if (skin.sets) {
      img.dataset.frames = JSON.stringify(skin.sets.swim);
      img.src = skin.sets.swim[0];
    } else {
      img.src = 'fish.svg';
    }
    stage.appendChild(img);
    card.appendChild(stage);

    const meta = document.createElement('div');
    meta.className = 'skin-meta';
    meta.innerHTML = `<b>${esc(skinDisplayName(skin))}</b><span>${esc(skin.note)}</span>`;
    card.appendChild(meta);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'skin-btn';
    if (equipped) {
      btn.textContent = '使用中';
      btn.disabled = true;
    } else if (locked) {
      btn.textContent = '更换';
      btn.addEventListener('click', () => requestHumanSkin());
    } else {
      btn.textContent = '更换';
      btn.addEventListener('click', () => equipSkin(skin.id));
    }
    card.appendChild(btn);
    list.appendChild(card);
  }
  startSkinPreview();
}

/* 面板里的预览也按 120ms 一帧循环，和游戏内一致。 */
function startSkinPreview() {
  clearInterval(skinPreviewTimer);
  const imgs = [...document.querySelectorAll('#skinList .skin-preview[data-frames]')];
  if (!imgs.length) return;
  let tick = 0;
  skinPreviewTimer = setInterval(() => {
    tick++;
    for (const img of imgs) {
      let frames;
      try { frames = JSON.parse(img.dataset.frames); } catch (_) { continue; }
      if (!frames || !frames.length) continue;
      img.src = frames[tick % frames.length];
    }
  }, SKIN_FRAME_MS);
}

async function openSkinModal() {
  // 先确认是不是 UP主 本人，再渲染（决定「拟人」还是「鲸鱼娘」）。
  await refreshAuthorStatus();
  renderSkinList();
  $('skinModal').classList.remove('hide');
  ensureSkinImages('human').catch(() => {});
}

function closeSkinModal() {
  $('skinModal').classList.add('hide');
  clearInterval(skinPreviewTimer);
}

function closeFollowModal() {
  $('followModal').classList.add('hide');
}


/* ------------------------------------------------------------------ */
/* 尺寸 / 场景                                                          */
/* ------------------------------------------------------------------ */

function resize() {
  S.w = innerWidth;
  S.h = innerHeight;
  S.dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(S.w * S.dpr);
  canvas.height = Math.round(S.h * S.dpr);
  canvas.style.width = `${S.w}px`;
  canvas.style.height = `${S.h}px`;
  ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  ctx.imageSmoothingEnabled = true;
  invalidatePanelRects();
  if (S.mode === 'menu') initDemoFish();
  initScreenSpecks();
  clampCamera();
}

function initWorldDecor() {
  const W = S.world.w;
  const H = S.world.h;
  S.bubbles = Array.from({ length: 72 }, () => ({
    x: rand(0, W),
    y: rand(0, H),
    r: rand(1.2, 4.6),
    v: rand(7, 25),
    drift: rand(-4, 4),
    phase: rand(0, TAU),
    alpha: rand(0.12, 0.45),
  }));
  S.patches = Array.from({ length: 8 }, () => ({
    x: rand(100, W - 100),
    y: rand(100, H - 100),
    r: rand(160, 450),
    hue: rand(185, 225),
    phase: rand(0, TAU),
  }));
}

function initScreenSpecks() {
  S.screenSpecks = Array.from({ length: 46 }, () => ({
    x: rand(0, S.w),
    y: rand(0, S.h),
    r: rand(0.5, 1.8),
    v: rand(1, 5),
    phase: rand(0, TAU),
  }));
}

function initDemoFish() {
  S.demoFish = [
    { x: S.w * 0.62, y: S.h * 0.28, size: 17, vx: -9, color: '#2f6fe4', alpha: 0.24, phase: rand(0, TAU), amp: 18, baseY: S.h * 0.28 },
    { x: S.w * 0.86, y: S.h * 0.43, size: 12, vx: -14, color: '#49a6ff', alpha: 0.2, phase: rand(0, TAU), amp: 12, baseY: S.h * 0.43 },
    { x: S.w * 0.73, y: S.h * 0.72, size: 25, vx: 7, color: '#4d6bfe', alpha: 0.26, phase: rand(0, TAU), amp: 23, baseY: S.h * 0.72 },
    { x: S.w * 0.94, y: S.h * 0.78, size: 9, vx: -8, color: '#6e8cff', alpha: 0.18, phase: rand(0, TAU), amp: 9, baseY: S.h * 0.78 },
    { x: S.w * 0.53, y: S.h * 0.8, size: 7, vx: -6, color: '#35b5ff', alpha: 0.14, phase: rand(0, TAU), amp: 7, baseY: S.h * 0.8 },
  ];
  for (const f of S.demoFish) f.wag = rand(0, TAU);
}

/* ------------------------------------------------------------------ */
/* 网络                                                                */
/* ------------------------------------------------------------------ */

function netUrl() {
  return WS_URL;
}

function apiUrl(path) {
  return SERVER_BASE + path;
}

function connect(name, reconnecting = false) {
  if (S.connecting) return;
  if (S.ws && (S.ws.readyState === 0 || S.ws.readyState === 1)) return;

  S.connecting = true;
  S.manualClose = false;
  S.blocked = false;
  S.name = name;
  if (S.reconnectTimer) {
    clearTimeout(S.reconnectTimer);
    S.reconnectTimer = null;
  }

  if (S.mode === 'menu') {
    $('startBtn').disabled = true;
    setMenuStatus(reconnecting ? '正在重新潜入深海…' : '正在潜入深海…', '');
  }
  setNet('', reconnecting ? '重连中' : '连接中');

  let ws;
  try {
    ws = new WebSocket(netUrl());
  } catch (err) {
    S.connecting = false;
    connectionFailed('浏览器无法建立连接');
    return;
  }
  S.ws = ws;

  const timeout = setTimeout(() => {
    if (S.ws === ws && ws.readyState !== 1) {
      try { ws.close(); } catch (_) { /* ignore */ }
    }
  }, 9000);

  let welcomeTimer = null;

  ws.onopen = () => {
    clearTimeout(timeout);
    S.connecting = false;
    // ticket 可能还没到（与 WS 握手并行获取）：这里先试一次，
    // 若票据尚未返回，等 ensureToySession 完成后会再试；两边都不漏。
    tryFlushHello(name);
    welcomeTimer = setTimeout(() => {
      if (S.ws === ws && !S.connected) {
        try { ws.close(4000, 'welcome timeout'); } catch (_) { /* ignore */ }
      }
    }, 10000);
  };

  ws.onmessage = (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch (_) { return; }
    onMessage(msg);
  };

  ws.onclose = () => {
    clearTimeout(timeout);
    if (welcomeTimer) clearTimeout(welcomeTimer);
    const wasCurrent = S.ws === ws;
    if (!wasCurrent) return;
    S.ws = null;
    S.connected = false;
    S.connecting = false;
    S.helloSentOn = null;
    stopNetTimers();
    if (S.manualClose) {
      S.manualClose = false;
      return;
    }
    if (S.blocked) return;
    if (S.mode === 'game') {
      scheduleReconnect();
    } else {
      connectionFailed('深海暂时没有回应，再试一次？');
    }
  };

  ws.onerror = () => {
    // close 事件会接管重连逻辑
  };
}

function connectionFailed(text) {
  S.connecting = false;
  if (S.mode === 'menu') {
    $('startBtn').disabled = false;
    setMenuStatus(text, 'bad');
  } else {
    showFatal(text);
  }
  setNet('bad', '未连接');
}

/*
 * 发 hello：WS 打开与票据到达是两个独立事件，谁后到就由谁触发这里。
 * 已经发过就不再重复（同一个连接只发一次），避免重复 hello 被服务端忽略或重连。
 */
function tryFlushHello(name) {
  const ws = S.ws;
  if (!ws || ws.readyState !== 1) return false;
  if (!S.ticket) return false;
  if (S.helloSentOn === ws) return true;
  send({ t: 'hello', name, level: S.toyResumeLevel || 1, ticket: S.ticket, skin: currentSkinId() });
  S.sentLevel = S.toyResumeLevel || 1;
  S.helloSentOn = ws;
  return true;
}

/* 兼容旧调用点。 */
function sendHello(ws, name) {
  if (ws && S.ws !== ws) return false;
  return tryFlushHello(name);
}

function scheduleReconnect() {
  if (S.manualClose || S.blocked || S.reconnectAttempts >= 6) {
    showFatal('和深海失联了。网络恢复后，重新下潜吧。');
    return;
  }
  S.reconnectAttempts++;
  setNet('bad', `重连 ${S.reconnectAttempts}/6`);
  showToast(`连接断开，${S.reconnectAttempts < 6 ? '正在重新潜入…' : ''}`);
  S.reconnectTimer = setTimeout(() => {
    S.reconnectTimer = null;
    if (!S.manualClose && !S.blocked && S.mode === 'game') connect(S.name, true);
  }, 1600);
}

function send(obj) {
  if (!S.ws || S.ws.readyState !== 1) return;
  try { S.ws.send(JSON.stringify(obj)); } catch (_) { /* ignore */ }
}

let inputTimer = null;
let pingTimer = null;

function startNetTimers() {
  stopNetTimers();
  inputTimer = setInterval(() => {
    if (!S.connected) return;
    send({
      t: 'i',
      a: Math.round(S.input.angle * 1000) / 1000,
      m: S.input.moving ? 1 : 0,
    });
  }, 33);
  pingTimer = setInterval(() => {
    if (!S.connected) return;
    sendPing();
  }, 1500);
  S.pingSamples = [];
  sendPing();
}

/* 每 1.5 秒探一次；显示取最近 6 次的最小值，代表当前可达的最佳往返。 */
function sendPing() {
  if (!S.connected) return;
  S.pingSentAt = performance.now();
  send({ t: 'ping', ts: Date.now() });
}

function stopNetTimers() {
  if (inputTimer) clearInterval(inputTimer);
  if (pingTimer) clearInterval(pingTimer);
  inputTimer = null;
  pingTimer = null;
}

function onMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.t === 'w') {
    onWelcome(msg);
  } else if (msg.t === 's') {
    applyState(msg);
  } else if (msg.t === 'f') {
    applyFood(msg);
  } else if (msg.t === 'r') {
    applyRoster(msg);
  } else if (msg.t === 'e') {
    if (Array.isArray(msg.ev) && msg.ev.length) handleEvents(msg.ev);
  } else if (msg.t === 'auth') {
    S.manualClose = true;
    S.blocked = true;
    S.ticket = null;
    try { S.ws?.close(); } catch (_) { /* ignore */ }
    if (msg.reason) console.warn('[bluefish] 服务端拒绝入场:', msg.reason);
    leaveGame();
    setMenuStatus('验证不通过，请重新进入', 'bad');
  } else if (msg.t === 'nameTaken') {
    S.manualClose = true;
    S.blocked = true;
    try { S.ws?.close(); } catch (_) { /* ignore */ }
    leaveGame();
    setMenuStatus('这个鱼名已经被用了，换一个吧', 'bad');
    $('nameInput').focus();
  } else if (msg.t === 'pong') {
    const measured = Math.max(0, Math.round(performance.now() - (S.pingSentAt || performance.now())));
    // 取最近 6 次里最好的一次：跨海链路偶发 300ms+ 抖动，
    // 用最小值代表「当前可达的最佳往返」，读数稳定、不会长期挂在尖峰上。
    S.pingSamples.push(measured);
    if (S.pingSamples.length > 6) S.pingSamples.shift();
    S.ping = Math.min(...S.pingSamples);
    paintPing();
  } else if (msg.t === 'afk') {
    if (msg.kick) {
      S.manualClose = true;
      S.blocked = false;
      try { S.ws?.close(); } catch (_) { /* ignore */ }
      leaveGame();
      setMenuStatus('长时间没有游动，已自动退出深海', 'bad');
      showToast('挂机太久，已退出', true);
    } else {
      const left = Number(msg.left) || 0;
      showToast(`长时间没有游动，${left} 秒后会自动退出`, true);
    }
  } else if (msg.t === 'full') {
    S.blocked = true;
    S.manualClose = true;
    showFatal('这片海已经挤满了 32 条大肥鱼，稍后再来。');
  }
}

function onWelcome(msg) {
  S.selfId = msg.id;
  S.world = { w: msg.world[0] || DEFAULT_WORLD.w, h: msg.world[1] || DEFAULT_WORLD.h };
  S.cfg = { ...S.cfg, ...(msg.cfg || {}) };
  S.serverOffset = (msg.now || Date.now()) - Date.now();
  S.players.clear();
  S.roster.clear();
  S.skins.clear();
  S.foods.clear();
  S.bosses.clear();
  S.effects = [];
  S.feed = [];
  S.feedDirty = true;
  S.lastStateAt = Date.now();
  S.connected = true;
  S.connecting = false;
  S.reconnectAttempts = 0;
  S.pred.init = false;
  S.pred.alive = true;
  S.death.visible = false;
  $('death').classList.add('hide');
  $('fatal').classList.add('hide');
  initWorldDecor();
  initDemoFish();
  startNetTimers();
  enterGame();
  if (!S.isMobile) {
    S.mouse.x = S.w / 2 + Math.min(280, S.w * 0.22);
    S.mouse.y = S.h / 2;
    S.mouse.has = true;
    S.mouse.inside = true;
    S.mouse.touch = false;
    S.input.angle = 0;
  } else {
    S.mouse.has = false;
    S.mouse.inside = false;
    S.mouse.touch = true;
    S.input.moving = false;
    S.input.angle = 0;
  }
}

function enterGame() {
  const first = S.mode !== 'game';
  S.mode = 'game';
  invalidatePanelRects();
  // 进入对局前再确认一次沉浸模式（手势上下文里更容易生效）。
  container.tries = 0;
  ensureImmersive();
  $('menu').classList.add('leaving');
  setTimeout(() => {
    if (S.mode === 'game') $('menu').classList.add('hide');
  }, 680);
  for (const id of ['topbar', 'hud', 'board', 'feed', 'miniWrap', 'hint', 'tools']) {
    $(id).classList.remove('hide');
  }
  $('joystick').classList.toggle('hide', !S.isMobile);
  $('dashBtn').classList.toggle('hide', !S.isMobile);
  $('death').classList.add('hide');
  $('helpModal').classList.add('hide');
  $('fatal').classList.add('hide');
  S.modalOpen = false;
  setNet('', '在线');
  if (first) {
    const coarse = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
    showToast(coarse ? '出生保护 5 秒 · 左侧摇杆移动 · 轻点冲刺' : '出生保护 5 秒 · 移动鼠标游动 · 点击冲刺', false);
    setTimeout(() => {
      if (S.mode === 'game' && localStorage.getItem('bluefish_played') !== '1') {
        showToast('大鱼碰到小鱼，直接吃掉', true);
        localStorage.setItem('bluefish_played', '1');
      }
    }, 3200);
  } else {
    showToast('重新潜入深海', false);
  }
}

function leaveGame() {
  queueLastLevelSave(S.pred.level);
  S.manualClose = true;
  invalidatePanelRects();
  S.blocked = false;
  if (S.reconnectTimer) {
    clearTimeout(S.reconnectTimer);
    S.reconnectTimer = null;
  }
  stopNetTimers();
  if (S.ws) {
    try { S.ws.close(1000, 'leave'); } catch (_) { /* ignore */ }
    S.ws = null;
  }
  S.connected = false;
  S.mode = 'menu';
  S.selfId = null;
  S.players.clear();
  S.roster.clear();
  S.foods.clear();
  S.bosses.clear();
  S.effects = [];
  S.feed = [];
  S.feedDirty = true;
  S.pred.init = false;
  S.pred.alive = true;
  S.input.moving = false;
  S.death.visible = false;
  for (const id of ['topbar', 'hud', 'board', 'feed', 'miniWrap', 'hint', 'tools', 'joystick', 'dashBtn', 'death', 'helpModal', 'fatal', 'bossWarning']) {
    $(id).classList.add('hide');
  }
  resetJoystick();
  const menu = $('menu');
  menu.classList.remove('hide');
  requestAnimationFrame(() => menu.classList.remove('leaving'));
  $('startBtn').disabled = false;
  setNet('', '未连接');
  setMenuStatus('已经回到海面。再下去看看？', '');
  initDemoFish();
}

/* ------------------------------------------------------------------ */
/* 消息应用                                                            */
/* ------------------------------------------------------------------ */

function applyRoster(msg) {
  if (!Array.isArray(msg.pl)) return;
  const next = new Map();
  for (const e of msg.pl) {
    next.set(e.id, {
      id: e.id,
      name: e.n || '一条鱼',
      color: e.c || '#4d6bfe',
      level: e.l || 1,
      alive: !!e.a,
      skin: e.s === 'human' ? 'human' : 'deepseek',
    });
    S.skins.set(e.id, e.s === 'human' ? 'human' : 'deepseek');
    S.nameCache.set(e.id, e.n || '一条鱼');
    const p = S.players.get(e.id);
    if (p) {
      p.name = e.n || p.name;
      p.color = e.c || p.color;
    }
  }
  S.roster = next;
  S.boardTimer = 999;
}

function applyFood(msg) {
  if (!Array.isArray(msg.f)) return;
  const next = new Map();
  for (const a of msg.f) {
    next.set(a[0], { id: a[0], x: a[1], y: a[2], type: a[3], r: a[4], phase: a[5] || 0 });
  }
  S.foods = next;
}

function ensureFish(id) {
  let p = S.players.get(id);
  if (p) return p;
  const r = S.roster.get(id);
  p = {
    id,
    name: r ? r.name : '一条鱼',
    color: r ? r.color : '#4d6bfe',
    level: 1, size: 26,
    x: 0, y: 0, tx: 0, ty: 0, angle: 0, ta: 0,
    vx: 0, vy: 0, svx: 0, svy: 0, speed: 0, lastX: 0, lastY: 0,
    dash: false, alive: true, invuln: false, stamina: 100, respawnIn: 0,
    init: false, wag: rand(0, TAU), trail: [], lastSeen: performance.now(),
    visRot: 0, visMirror: false, facingInit: false,
  };
  S.players.set(id, p);
  return p;
}

function applyState(msg) {
  if (!Array.isArray(msg.p)) return;
  const now = performance.now();
  S.lastStateAt = Date.now();
  S.serverOffset = (msg.now || Date.now()) - Date.now();
  const seen = new Set();

  for (const a of msg.p) {
    const [id, x, y, angle, level, size, dash, alive, invuln, stamina, respawnIn, svx, svy] = a;
    const p = ensureFish(id);
    const r = S.roster.get(id);
    if (r) {
      p.name = r.name;
      p.color = r.color;
    }
    p.svx = svx || 0;
    p.svy = svy || 0;
    const lead = Math.min(0.32, (S.ping || 80) / 2000 + 0.05);
    p.tx = clamp(x + p.svx * lead, size, S.world.w - size);
    p.ty = clamp(y + p.svy * lead, size, S.world.h - size);
    p.ta = angle;
    p.level = level; p.size = size;
    p.dash = !!dash; p.alive = !!alive; p.invuln = !!invuln;
    p.stamina = stamina; p.respawnIn = respawnIn;
    p.lastSeen = now;
    seen.add(id);
    if (!p.init) {
      p.x = p.tx; p.y = p.ty;
      p.angle = angle; p.ta = angle;
      p.lastX = p.x; p.lastY = p.y;
      p.init = true;
    }
    if (id === S.selfId) {
      syncSelf(p, now);
    }
  }

  for (const [id, p] of S.players) {
    if (!seen.has(id) && id !== S.selfId && now - p.lastSeen > 3200) {
      S.players.delete(id);
    }
  }

  const nextBosses = new Map();
  if (Array.isArray(msg.bs)) {
    const lead = Math.min(0.32, (S.ping || 80) / 2000 + 0.05);
    for (const item of msg.bs) {
      if (!Array.isArray(item)) continue;
      const [id, x, y, angle, size, _active, bvx, bvy] = item;
      let boss = S.bosses.get(id);
      if (!boss) {
        boss = {
          id, x, y, tx: x + (bvx || 0) * lead, ty: y + (bvy || 0) * lead,
          angle, ta: angle, size, svx: bvx || 0, svy: bvy || 0,
          wag: rand(0, TAU), trail: [], init: true,
          visRot: 0, visMirror: false, facingInit: false,
        };
        boss.x = boss.tx;
        boss.y = boss.ty;
      } else {
        boss.tx = clamp(x + (bvx || 0) * lead, size, S.world.w - size);
        boss.ty = clamp(y + (bvy || 0) * lead, size, S.world.h - size);
        boss.ta = angle;
        boss.size = size;
        boss.svx = bvx || 0;
        boss.svy = bvy || 0;
      }
      nextBosses.set(id, boss);
    }
  }
  S.bosses = nextBosses;

  if (Array.isArray(msg.ev) && msg.ev.length) handleEvents(msg.ev);
  if (S.players.get(S.selfId) && !S.players.get(S.selfId).alive) {
    if (!S.death.visible) {
      const p = S.players.get(S.selfId);
      showDeath(S.death.killer || '一条大鱼', S.death.boss, Math.max(300, p.respawnIn || S.cfg.respawnMs));
    }
  }
}

function syncSelf(p, now) {
  const pred = S.pred;
  // 服务器已经接受开局的继承等级，但首帧状态可能还在路上：先本地按目标等级显示，避免 HUD 闪回 1 级。
  if (S.sentLevel > 1 && p.level < S.sentLevel && performance.now() - p.lastSeen < 1500) {
    p.level = S.sentLevel;
    p.size = 22 + p.level * 3.6;
  }
  if (!p.alive) {
    pred.alive = false;
    pred.stamina = p.stamina;
    if (S.death.visible) {
      S.death.until = now + Math.max(150, p.respawnIn || 0);
    }
    return;
  }

  const wasDead = !pred.alive;
  pred.alive = true;
  // p.tx / p.ty 已经是服务器位置 + 速度投影，不能再拿本地渲染位置 p.x / p.y 做校正。
  const sx = p.tx;
  const sy = p.ty;
  const err = dist(pred.x, pred.y, sx, sy);
  const localNow = performance.now();
  const dashGrace = localNow < pred.dashUntil + 150
    || (pred.lastDash && localNow - pred.lastDash < 320);
  if (!pred.init || wasDead || (err > 260 && !dashGrace)) {
    pred.x = sx; pred.y = sy;
    pred.vx = 0; pred.vy = 0;
    pred.angle = p.angle;
    pred.dashUntil = 0;
    pred.init = true;
  } else if (!dashGrace && err > 1) {
    // 每帧状态只做小步校正，避免网络抖动把鱼突然拉回去。
    const step = Math.min(6, err * 0.35);
    pred.x += ((sx - pred.x) / err) * step;
    pred.y += ((sy - pred.y) / err) * step;
  }
  pred.level = p.level;
  pred.size = p.size;
  if (!pred.lastDash || now - pred.lastDash > 500) pred.stamina = p.stamina;
  if (wasDead) {
    hideDeath();
    showToast('你回来了', true);
  }
  if (S.death.visible) hideDeath();
}

function nameOf(id) {
  if (id === -1) return '巨型鱼';
  const p = S.players.get(id);
  const r = S.roster.get(id);
  const n = (p && p.name) || (r && r.name) || S.nameCache.get(id) || '一条鱼';
  if (n && n !== '一条鱼') S.nameCache.set(id, n);
  return n;
}

function handleEvents(evs) {
  for (const ev of evs) {
    const type = ev[0];
    if (type === 'f') {
      const x = ev[1], y = ev[2], kind = ev[3];
      if (inView(x, y, 220)) {
        spawnFoodBurst(x, y, kind);
        if (S.pred.init && dist(x, y, S.pred.x, S.pred.y) < 700) playEat();
      }
    } else if (type === 'rf') {
      // 白饭：+0.3 级
      const x = ev[2], y = ev[3];
      if (inView(x, y, 260)) spawnFoodBurst(x, y, 1);
      if (ev[1] === S.selfId) {
        showToast('白饭 · 等级 +0.2', true);
        playEat();
      }
    } else if (type === 'k') {
      const bossKill = ev[1] === -1 || ev[6] === 1;
      const killer = bossKill ? '巨型鱼' : nameOf(ev[1]);
      const victim = nameOf(ev[2]);
      const x = ev[3], y = ev[4];
      spawnKillBurst(x, y);
      addFeed(
        `<b>${esc(killer)}</b> 吞噬了 <b>${esc(victim)}</b>`,
        ev[1] === S.selfId || ev[2] === S.selfId,
      );
      if (ev[1] === S.selfId) {
        showToast(`吞噬 ${victim}`, true);
        playKill();
      }
      if (ev[2] === S.selfId) {
        S.death.killer = killer;
        S.death.boss = bossKill;
        showDeath(killer, bossKill, S.cfg.respawnMs);
        playDeath();
      }
    } else if (type === 'l') {
      if (ev[1] === S.selfId) {
        showToast(`升级到 Lv.${ev[2]}`, true);
        playLevel();
        spawnLevelBurst();
      }
    } else if (type === 'r') {
      if (ev[1] === S.selfId) {
        hideDeath();
        S.cam.shake = 0;
      }
    } else if (type === 'G') {
      addFeed('<b>巨型鱼</b> 闯入深海，锁定目标开始追猎', true);
      showToast('巨型鱼出没！它会一直追到吃到鱼', true);
      playBoss();
    } else if (type === 'X') {
      addFeed('<b>巨型鱼</b> 结束追猎离开了深海', false);
    } else if (type === 'q') {
      const n = nameOf(ev[1]);
      if (n) addFeed(`<b>${esc(n)}</b> 离开了深海`, false);
    }
  }
}

function addFeed(html, self) {
  S.feed.push({ html, self: !!self, at: performance.now() });
  if (S.feed.length > 4) S.feed.shift();
  S.feedDirty = true;
}

/* ------------------------------------------------------------------ */
/* 操作                                                                */
/* ------------------------------------------------------------------ */

function updateInput() {
  if (!S.pred.init || !S.pred.alive || S.modalOpen) {
    S.input.moving = false;
    return;
  }
  if (S.isMobile) {
    S.input.moving = S.joy.active && S.joy.mag > 0.18;
    return;
  }
  const sx = (S.pred.x - S.cam.x) * S.cam.zoom + S.w / 2;
  const sy = (S.pred.y - S.cam.y) * S.cam.zoom + S.h / 2;
  const dx = S.mouse.x - sx;
  const dy = S.mouse.y - sy;
  const d = Math.hypot(dx, dy);
  if (d > 1) S.input.angle = Math.atan2(dy, dx);
  const wantMove = S.mouse.has && S.mouse.inside && d > 42;
  S.input.moving = wantMove;
}

function tryDash() {
  if (S.mode !== 'game' || !S.connected || !S.pred.alive) return;
  const now = performance.now();
  if (now - S.pred.lastDash < S.cfg.dashCd) return;
  if (S.pred.stamina < S.cfg.dashCost) {
    flashStamina();
    return;
  }
  S.pred.stamina = Math.max(0, S.pred.stamina - S.cfg.dashCost);
  S.pred.lastDash = now;
  S.pred.localDashAt = now;
  S.pred.dashUntil = now + S.cfg.dashDur;
  S.pred.dashAngle = S.input.angle;
  S.pred.vx = Math.cos(S.input.angle) * (S.cfg.speedBase - (S.pred.level - 1) * S.cfg.speedStep) * S.cfg.dashMul;
  S.pred.vy = Math.sin(S.input.angle) * (S.cfg.speedBase - (S.pred.level - 1) * S.cfg.speedStep) * S.cfg.dashMul;
  send({ t: 'd', a: S.input.angle });
  spawnDashBubbles();
  playDash();
}

function flashStamina() {
  const bar = $('staminaBar');
  bar.style.filter = 'brightness(1.9) saturate(0.4)';
  setTimeout(() => { bar.style.filter = ''; }, 140);
}

function onPointerDown(e) {
  if (S.mode !== 'game' || S.modalOpen) return;
  if (e.button !== undefined && e.button !== 0) return;
  S.mouse.x = e.clientX;
  S.mouse.y = e.clientY;
  S.mouse.has = true;
  S.mouse.inside = true;
  S.mouse.touch = e.pointerType === 'touch';
  S.mouse.down = true;
  S.mouse.downAt = performance.now();
  S.mouse.downX = e.clientX;
  S.mouse.downY = e.clientY;
  S.mouse.pointerId = e.pointerId;
  S.mouseMoveAt = performance.now();
}

function onPointerMove(e) {
  if (e.pointerType === 'touch' && !S.mouse.down) return;
  S.mouse.x = e.clientX;
  S.mouse.y = e.clientY;
  S.mouse.has = true;
  S.mouse.inside = true;
  S.mouse.touch = e.pointerType === 'touch';
  S.mouseMoveAt = performance.now();
}

function onPointerUp(e) {
  if (!S.mouse.down) return;
  const dt = performance.now() - S.mouse.downAt;
  const moved = dist(e.clientX, e.clientY, S.mouse.downX, S.mouse.downY);
  S.mouse.down = false;
  S.mouse.pointerId = null;
  if (dt < 280 && moved < 14) {
    S.mouse.x = e.clientX;
    S.mouse.y = e.clientY;
    S.mouse.has = true;
    updateInput();
    tryDash();
  }
}

function setupInput() {
  S.mouse.touch = S.isMobile;
  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', () => { S.mouse.down = false; });
  window.addEventListener('blur', () => {
    S.mouse.down = false;
    S.input.moving = false;
    S.mouse.inside = false;
  });
  document.addEventListener('mouseleave', () => {
    S.mouse.inside = false;
    S.input.moving = false;
  });
  document.addEventListener('mouseenter', () => { S.mouse.inside = true; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && S.mode === 'game' && !S.modalOpen) {
      e.preventDefault();
      if (!e.repeat) tryDash();
    } else if (e.key === 'Escape' && S.modalOpen) {
      hideHelp();
    } else if ((e.key === 'm' || e.key === 'M') && S.mode === 'game') {
      toggleSound();
    }
  });
}

/* ------------------------------------------------------------------ */
/* 手机摇杆                                                            */
/* ------------------------------------------------------------------ */

const JOY_RADIUS = 36;

function resetJoystick() {
  S.joy.active = false;
  S.joy.pointerId = null;
  S.joy.x = 0;
  S.joy.y = 0;
  S.joy.mag = 0;
  S.input.moving = false;
  const knob = $('joystickKnob');
  if (knob) knob.style.transform = 'translate(-50%, -50%)';
}

function updateJoystick(e) {
  const base = $('joystick');
  if (!base) return;
  const rect = base.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  let dx = e.clientX - cx;
  let dy = e.clientY - cy;
  const d = Math.hypot(dx, dy);
  if (d > JOY_RADIUS) {
    dx = (dx / d) * JOY_RADIUS;
    dy = (dy / d) * JOY_RADIUS;
  }
  S.joy.x = dx;
  S.joy.y = dy;
  S.joy.mag = Math.min(1, d / JOY_RADIUS);
  if (d > 4) S.input.angle = Math.atan2(dy, dx);
  S.input.moving = S.joy.mag > 0.18;
  const knob = $('joystickKnob');
  if (knob) knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
}

function setupJoystick() {
  const base = $('joystick');
  if (!base) return;
  base.addEventListener('pointerdown', (e) => {
    if (!S.isMobile || S.mode !== 'game') return;
    e.preventDefault();
    e.stopPropagation();
    S.joy.active = true;
    S.joy.pointerId = e.pointerId;
    try { base.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    updateJoystick(e);
  });
  base.addEventListener('pointermove', (e) => {
    if (!S.joy.active || e.pointerId !== S.joy.pointerId) return;
    e.preventDefault();
    updateJoystick(e);
  });
  const end = (e) => {
    if (!S.joy.active || (e.pointerId != null && e.pointerId !== S.joy.pointerId)) return;
    try { base.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    resetJoystick();
  };
  base.addEventListener('pointerup', end);
  base.addEventListener('pointercancel', end);
  base.addEventListener('lostpointercapture', resetJoystick);
}

function setupDashButton() {
  const btn = $('dashBtn');
  if (!btn) return;
  btn.addEventListener('pointerdown', (e) => {
    if (!S.isMobile || S.mode !== 'game' || S.modalOpen) return;
    e.preventDefault();
    e.stopPropagation();
    tryDash();
    if (navigator.vibrate) navigator.vibrate(12);
  });
}

/* ------------------------------------------------------------------ */
/* 每帧更新                                                            */
/* ------------------------------------------------------------------ */

function update(dt) {
  S.time += dt;
  updateShake(dt);

  if (S.mode === 'menu') {
    updateDemo(dt);
    updateAmbient(dt);
    return;
  }

  updateInput();
  stepPrediction(dt);
  updateFish(dt);
  updateBosses(dt);
  updateEffects(dt);
  updateCamera(dt);
  updateAmbient(dt);
}

function updateDemo(dt) {
  for (const f of S.demoFish) {
    f.x += f.vx * dt;
    f.wag += dt * (2.4 + Math.min(12, Math.abs(f.vx) * 0.8));
    if (f.vx < 0 && f.x < -160) f.x = S.w + 120;
    if (f.vx > 0 && f.x > S.w + 160) f.x = -120;
    f.y = f.baseY + Math.sin(S.time * 0.55 + f.phase) * f.amp;
  }
}

function stepPrediction(dt) {
  const pred = S.pred;
  if (!pred.init) return;
  const fish = S.players.get(S.selfId);
  if (fish && !fish.alive) {
    pred.alive = false;
    return;
  }
  pred.alive = true;
  const now = performance.now();
  const maxSpeed = S.cfg.speedBase - (pred.level - 1) * S.cfg.speedStep;
  const dashing = now < pred.dashUntil;
  let tx = 0;
  let ty = 0;
  if (dashing) {
    const a = pred.dashAngle;
    tx = Math.cos(a) * maxSpeed * S.cfg.dashMul;
    ty = Math.sin(a) * maxSpeed * S.cfg.dashMul;
  } else if (S.input.moving) {
    tx = Math.cos(S.input.angle) * maxSpeed;
    ty = Math.sin(S.input.angle) * maxSpeed;
  }
  const k = 1 - Math.exp(-dt * (dashing ? 22 : 8.5));
  pred.vx += (tx - pred.vx) * k;
  pred.vy += (ty - pred.vy) * k;
  pred.x += pred.vx * dt;
  pred.y += pred.vy * dt;

  const m = pred.size + 12;
  if (pred.x < m) { pred.x = m; pred.vx = Math.abs(pred.vx) * 0.2; }
  if (pred.x > S.world.w - m) { pred.x = S.world.w - m; pred.vx = -Math.abs(pred.vx) * 0.2; }
  if (pred.y < m) { pred.y = m; pred.vy = Math.abs(pred.vy) * 0.2; }
  if (pred.y > S.world.h - m) { pred.y = S.world.h - m; pred.vy = -Math.abs(pred.vy) * 0.2; }

  const targetAngle = dashing ? pred.dashAngle : S.input.angle;
  pred.angle += shortest(pred.angle, targetAngle) * Math.min(1, dt * 12);
  pred.stamina = Math.min(100, pred.stamina + S.cfg.staminaRegen * dt);
}

function updateFish(dt) {
  const self = S.players.get(S.selfId);
  for (const p of S.players.values()) {
    const isSelf = p.id === S.selfId;
    if (isSelf && S.pred.init) {
      p.x = S.pred.x;
      p.y = S.pred.y;
      p.angle = S.pred.angle;
      p.speed = Math.hypot(S.pred.vx, S.pred.vy);
    } else if (p.init) {
      const d = dist(p.x, p.y, p.tx, p.ty);
      if (d > 520) {
        p.x = p.tx; p.y = p.ty;
      } else {
        const k = 1 - Math.exp(-dt * 30);
        p.x += (p.tx - p.x) * k;
        p.y += (p.ty - p.y) * k;
      }
      const speed = dist(p.x, p.y, p.lastX, p.lastY) / Math.max(dt, 0.001);
      p.speed = lerp(p.speed, Math.min(650, speed), 0.25);
      p.angle += shortest(p.angle, p.ta) * Math.min(1, dt * 16);
    }
    p.lastX = p.x;
    p.lastY = p.y;
    const moving = p.speed > 24;
    p.wag += dt * (2.2 + Math.min(17, p.speed * 0.06));
    updateVisualFacing(p, isSelf && S.pred.init ? S.input.angle : p.angle, dt);
    if (p.alive && (p.dash || p.speed > 250) && (isSelf ? performance.now() < S.pred.dashUntil : true)) {
      p.trail.push({ x: p.x, y: p.y, a: p.angle, t: S.time });
      if (p.trail.length > 9) p.trail.shift();
    } else if (p.trail.length) {
      p.trail.shift();
    }
    if (!p.alive && isSelf) {
      p.x = S.pred.x;
      p.y = S.pred.y;
    }
  }
  if (self) self.speed = Math.hypot(S.pred.vx, S.pred.vy);
}

function updateBosses(dt) {
  for (const boss of S.bosses.values()) {
    const d = dist(boss.x, boss.y, boss.tx, boss.ty);
    if (d > 360) {
      boss.x = boss.tx;
      boss.y = boss.ty;
    } else {
      const k = 1 - Math.exp(-dt * 30);
      boss.x += (boss.tx - boss.x) * k;
      boss.y += (boss.ty - boss.y) * k;
    }
    boss.angle += shortest(boss.angle, boss.ta) * Math.min(1, dt * 14);
    boss.wag += dt * 9;
    updateVisualFacing(boss, boss.angle, dt);
    boss.trail.push({ x: boss.x, y: boss.y, t: S.time });
    if (boss.trail.length > 14) boss.trail.shift();
    if (S.pred.init) {
      const db = dist(boss.x, boss.y, S.pred.x, S.pred.y);
      if (db < 420 && S.pred.alive) {
        S.cam.shake = Math.max(S.cam.shake, (1 - db / 420) * 3.5);
      }
    }
  }
}

function updateCamera(dt) {
  const targetX = S.pred.init ? S.pred.x : S.world.w / 2;
  const targetY = S.pred.init ? S.pred.y : S.world.h / 2;
  const k = 1 - Math.exp(-dt * 5.5);
  S.cam.x += (targetX - S.cam.x) * k;
  S.cam.y += (targetY - S.cam.y) * k;
  const base = Math.sqrt((S.w * S.h) / (1360 * 820));
  const levelZoom = 1 - Math.min(0.13, (Math.max(1, S.pred.level) - 1) * 0.012);
  const targetZoom = clamp(base * levelZoom, 0.55, 1.22);
  S.cam.zoom += (targetZoom - S.cam.zoom) * Math.min(1, dt * 2.5);
  clampCamera();
}

function clampCamera() {
  const halfW = S.w / 2 / S.cam.zoom;
  const halfH = S.h / 2 / S.cam.zoom;
  if (S.world.w <= halfW * 2) S.cam.x = S.world.w / 2;
  else S.cam.x = clamp(S.cam.x, halfW, S.world.w - halfW);
  if (S.world.h <= halfH * 2) S.cam.y = S.world.h / 2;
  else S.cam.y = clamp(S.cam.y, halfH, S.world.h - halfH);
}

function updateShake(dt) {
  if (S.cam.shake > 0.1) {
    S.cam.shake *= Math.exp(-dt * 7);
    S.cam.sx = rand(-S.cam.shake, S.cam.shake);
    S.cam.sy = rand(-S.cam.shake, S.cam.shake);
  } else {
    S.cam.shake = 0;
    S.cam.sx = 0;
    S.cam.sy = 0;
  }
}

function updateAmbient(dt) {
  for (const b of S.bubbles) {
    b.y -= b.v * dt;
    b.x += Math.sin(S.time * 0.7 + b.phase) * b.drift * dt;
    if (b.y < -10) {
      b.y = S.world.h + 10;
      b.x = rand(0, S.world.w);
    }
  }
  for (const s of S.screenSpecks) {
    s.y -= s.v * dt;
    s.x += Math.sin(S.time * 0.3 + s.phase) * 2 * dt;
    if (s.y < -4) { s.y = S.h + 4; s.x = rand(0, S.w); }
  }
}

function updateEffects(dt) {
  for (let i = S.effects.length - 1; i >= 0; i--) {
    const e = S.effects[i];
    e.life -= dt;
    if (e.life <= 0) {
      S.effects.splice(i, 1);
      continue;
    }
    if (e.vx) e.x += e.vx * dt;
    if (e.vy) e.y += e.vy * dt;
    if (e.vx) e.vx *= Math.pow(0.2, dt);
    if (e.vy) e.vy *= Math.pow(0.2, dt);
    if (e.rise) e.y -= e.rise * dt;
  }
  for (let i = S.feed.length - 1; i >= 0; i--) {
    if (performance.now() - S.feed[i].at > 5200) {
      S.feed.splice(i, 1);
      S.feedDirty = true;
    }
  }
}

/* ------------------------------------------------------------------ */
/* 特效                                                                */
/* ------------------------------------------------------------------ */

function addEffect(e) {
  e.life = e.life ?? 0.7;
  e.maxLife = e.maxLife ?? e.life;
  S.effects.push(e);
  if (S.effects.length > 180) S.effects.shift();
}

function spawnFoodBurst(x, y, kind) {
  const color = kind === 1 ? '#ffd479' : kind === 2 ? '#8fe9ff' : '#74efff';
  for (let i = 0; i < 5; i++) {
    addEffect({
      type: 'dot', x, y,
      vx: rand(-45, 45), vy: rand(-45, 45),
      r: rand(1.5, 3.4), color, life: rand(0.35, 0.7), maxLife: 0.7,
    });
  }
  addEffect({ type: 'ring', x, y, r: 5, grow: 55, color, life: 0.4, maxLife: 0.4, width: 1.2 });
}

function spawnKillBurst(x, y) {
  for (let i = 0; i < 24; i++) {
    addEffect({
      type: 'bubble', x, y,
      vx: rand(-130, 130), vy: rand(-130, 130),
      r: rand(1.6, 6), color: i % 4 === 0 ? '#ffb3b3' : '#7bdcff',
      life: rand(0.5, 1.2), maxLife: 1.2, rise: rand(10, 50),
    });
  }
  addEffect({ type: 'ring', x, y, r: 10, grow: 240, color: '#ffd0d6', life: 0.55, maxLife: 0.55, width: 2 });
  addEffect({ type: 'text', x, y, text: '吞噬', color: '#ffd479', size: 16, life: 0.9, maxLife: 0.9, rise: 28 });
}

function spawnDashBubbles() {
  if (!S.pred.init) return;
  const back = S.input.angle + Math.PI;
  for (let i = 0; i < 8; i++) {
    addEffect({
      type: 'bubble',
      x: S.pred.x + Math.cos(back) * rand(5, 22) + rand(-10, 10),
      y: S.pred.y + Math.sin(back) * rand(5, 22) + rand(-10, 10),
      vx: Math.cos(back) * rand(30, 90) + rand(-30, 30),
      vy: Math.sin(back) * rand(30, 90) + rand(-30, 30),
      r: rand(1.2, 4.5), color: '#9eeaff', life: rand(0.3, 0.65), maxLife: 0.65, rise: 25,
    });
  }
}

function spawnLevelBurst() {
  if (!S.pred.init) return;
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * TAU;
    addEffect({
      type: 'dot',
      x: S.pred.x + Math.cos(a) * 18,
      y: S.pred.y + Math.sin(a) * 18,
      vx: Math.cos(a) * rand(45, 110),
      vy: Math.sin(a) * rand(45, 110),
      r: rand(1.5, 3.5), color: '#ffd479', life: rand(0.4, 0.8), maxLife: 0.8,
    });
  }
  addEffect({ type: 'ring', x: S.pred.x, y: S.pred.y, r: 10, grow: 130, color: '#ffd479', life: 0.55, maxLife: 0.55, width: 2 });
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

function render() {
  const dpr = S.dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  drawBackdrop(S.time);

  if (S.mode === 'menu') {
    drawDemoFish();
    drawForegroundSpecks();
    return;
  }

  ctx.save();
  ctx.translate(S.w / 2 + S.cam.sx, S.h / 2 + S.cam.sy);
  ctx.scale(S.cam.zoom, S.cam.zoom);
  ctx.translate(-S.cam.x, -S.cam.y);

  drawWorld();
  drawAmbientBubbles();
  drawFood();
  drawAllFish();
  drawBosses();
  drawEffects();

  ctx.restore();

  drawNameTags();
  drawBossTags();
  drawBossIndicators();
  drawCursor();
}

function drawBackdrop(t) {
  const w = S.w;
  const h = S.h;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#031c33');
  g.addColorStop(0.42, '#021627');
  g.addColorStop(1, '#000b16');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (let i = 0; i < 5; i++) {
    const x = w * (0.05 + i * 0.22) + Math.sin(t * 0.07 + i * 1.7) * 55;
    const len = h * (0.8 + (i % 3) * 0.16);
    const grad = ctx.createLinearGradient(x, 0, x + 220, len);
    grad.addColorStop(0, 'rgba(36, 132, 226, 0.10)');
    grad.addColorStop(0.45, 'rgba(28, 104, 200, 0.035)');
    grad.addColorStop(1, 'rgba(10, 40, 90, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(x - 80, 0);
    ctx.lineTo(x + 34, 0);
    ctx.lineTo(x + 240, len);
    ctx.lineTo(x + 90, len);
    ctx.closePath();
    ctx.fill();
  }
  for (let i = 0; i < 4; i++) {
    const cx = w * (0.18 + i * 0.24) + Math.sin(t * 0.12 + i) * 90;
    const cy = h * (0.28 + (i % 2) * 0.35);
    const r = h * (0.25 + (i % 3) * 0.08);
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, 'rgba(24, 114, 190, 0.08)');
    grad.addColorStop(0.6, 'rgba(12, 64, 120, 0.03)');
    grad.addColorStop(1, 'rgba(0, 20, 50, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }
  ctx.restore();

  for (const s of S.screenSpecks) {
    const a = 0.07 + 0.12 * (0.5 + 0.5 * Math.sin(t * 1.2 + s.phase));
    ctx.globalAlpha = a;
    ctx.fillStyle = '#c7ecff';
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawForegroundSpecks() {
  // 菜单底部微光
  const g = ctx.createRadialGradient(S.w * 0.72, S.h * 0.62, 0, S.w * 0.72, S.h * 0.62, S.w * 0.42);
  g.addColorStop(0, 'rgba(54, 105, 255, 0.06)');
  g.addColorStop(1, 'rgba(54, 105, 255, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S.w, S.h);
}

function drawDemoFish() {
  if (!spriteReady) return;
  for (const f of S.demoFish) {
    const sp = tinted(f.color);
    if (!sp) continue;
    const wag = Math.sin(f.wag) * 0.3;
    drawFishSprite(sp, f.x, f.y, f.vx < 0 ? Math.PI : 0, f.size, wag, f.alpha, {
      glow: false,
      rot: 0,
      mirror: f.vx > 0,
    });
    ctx.globalAlpha = f.alpha * 0.5;
    ctx.fillStyle = f.color;
    ctx.beginPath();
    ctx.arc(f.x - (f.vx < 0 ? -1 : 1) * f.size * 1.4, f.y + f.size * 0.2, f.size * 0.2, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

function drawWorld() {
  const W = S.world.w;
  const H = S.world.h;
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#072d4a');
  g.addColorStop(0.35, '#04213a');
  g.addColorStop(0.72, '#03182b');
  g.addColorStop(1, '#020f1d');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (const p of S.patches) {
    const cx = p.x + Math.sin(S.time * 0.06 + p.phase) * 40;
    const cy = p.y + Math.cos(S.time * 0.05 + p.phase) * 30;
    const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, p.r);
    rg.addColorStop(0, `hsla(${p.hue}, 90%, 62%, 0.075)`);
    rg.addColorStop(0.55, `hsla(${p.hue}, 85%, 50%, 0.025)`);
    rg.addColorStop(1, 'rgba(0, 30, 60, 0)');
    ctx.fillStyle = rg;
    ctx.fillRect(cx - p.r, cy - p.r, p.r * 2, p.r * 2);
  }
  ctx.restore();

  // 深海边界
  ctx.save();
  const edge = 34;
  const topGrad = ctx.createLinearGradient(0, 0, 0, edge);
  topGrad.addColorStop(0, 'rgba(0, 7, 16, 0.72)');
  topGrad.addColorStop(1, 'rgba(2, 15, 28, 0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, W, edge);
  const bottomGrad = ctx.createLinearGradient(0, H - edge, 0, H);
  bottomGrad.addColorStop(0, 'rgba(2, 15, 28, 0)');
  bottomGrad.addColorStop(1, 'rgba(0, 7, 16, 0.72)');
  ctx.fillStyle = bottomGrad;
  ctx.fillRect(0, H - edge, W, edge);
  const leftGrad = ctx.createLinearGradient(0, 0, edge, 0);
  leftGrad.addColorStop(0, 'rgba(0, 7, 16, 0.58)');
  leftGrad.addColorStop(1, 'rgba(2, 15, 28, 0)');
  ctx.fillStyle = leftGrad;
  ctx.fillRect(0, 0, edge, H);
  const rightGrad = ctx.createLinearGradient(W - edge, 0, W, 0);
  rightGrad.addColorStop(0, 'rgba(2, 15, 28, 0)');
  rightGrad.addColorStop(1, 'rgba(0, 7, 16, 0.58)');
  ctx.fillStyle = rightGrad;
  ctx.fillRect(W - edge, 0, edge, H);
  ctx.strokeStyle = 'rgba(83, 183, 255, 0.055)';
  ctx.lineWidth = 46;
  ctx.strokeRect(23, 23, W - 46, H - 46);
  ctx.strokeStyle = 'rgba(96, 198, 255, 0.14)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(30, 30, W - 60, H - 60);
  ctx.restore();
}

function drawAmbientBubbles() {
  const view = viewBounds(80);
  for (const b of S.bubbles) {
    if (b.x < view.x0 || b.x > view.x1 || b.y < view.y0 || b.y > view.y1) continue;
    ctx.globalAlpha = b.alpha * (0.55 + 0.45 * Math.sin(S.time * 1.4 + b.phase));
    ctx.strokeStyle = 'rgba(163, 227, 255, 0.8)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = 'rgba(190, 240, 255, 0.4)';
    ctx.beginPath();
    ctx.arc(b.x - b.r * 0.35, b.y - b.r * 0.35, b.r * 0.22, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawFood() {
  const view = viewBounds(100);
  for (const f of S.foods.values()) {
    if (f.x < view.x0 || f.x > view.x1 || f.y < view.y0 || f.y > view.y1) continue;
    const pulse = 0.86 + 0.14 * Math.sin(S.time * 2.1 + f.phase);
    if (f.type === 2) {
      // 稀有食物：白饭（+0.2 级，最高一档）
      const s = (f.r * 3.9) * pulse;
      const wob = Math.sin(S.time * 1.6 + f.phase) * 0.08;
      const gl = ctx.createRadialGradient(f.x, f.y, f.r * 0.35, f.x, f.y, s * 1.05);
      gl.addColorStop(0, 'rgba(255, 252, 236, 0.30)');
      gl.addColorStop(0.5, 'rgba(255, 238, 196, 0.14)');
      gl.addColorStop(1, 'rgba(255, 214, 140, 0)');
      ctx.fillStyle = gl;
      ctx.beginPath();
      ctx.arc(f.x, f.y, s * 1.05, 0, TAU);
      ctx.fill();
      if (riceReady && riceImg) {
        ctx.save();
        ctx.translate(f.x, f.y);
        ctx.rotate(wob);
        ctx.globalAlpha = 0.99;
        ctx.drawImage(riceImg, -s / 2, -s / 2, s, s);
        ctx.restore();
        ctx.globalAlpha = 1;
      } else {
        ctx.fillStyle = 'rgba(255, 250, 238, 0.95)';
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r * 0.8, 0, TAU);
        ctx.fill();
      }
      // 双层光环 + 绕行光点，比珍珠更亮一档
      ctx.strokeStyle = 'rgba(255, 246, 214, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(f.x, f.y, s * 0.62 + Math.sin(S.time * 2.4 + f.phase) * 2, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255, 224, 150, 0.34)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(f.x, f.y, s * 0.78 + Math.sin(S.time * 1.9 + f.phase) * 3, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 252, 236, 0.9)';
      for (let k = 0; k < 4; k++) {
        const ang = S.time * 0.9 + f.phase + (k * Math.PI) / 2;
        const rr = s * 0.55;
        ctx.beginPath();
        ctx.arc(f.x + Math.cos(ang) * rr, f.y + Math.sin(ang) * rr, 1.5, 0, TAU);
        ctx.fill();
      }
      continue;
    }
    if (f.type === 1) {
      const s = 54 * pulse;
      ctx.globalAlpha = 0.92;
      ctx.drawImage(goldOrb, f.x - s / 2, f.y - s / 2, s, s);
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(255, 246, 208, 0.96)';
      ctx.beginPath();
      ctx.arc(f.x, f.y, 3.6, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 220, 130, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(f.x, f.y, 11 + Math.sin(S.time * 2.5 + f.phase) * 2, 0, TAU);
      ctx.stroke();
    } else {
      const s = (23 + f.r * 3.2) * pulse;
      ctx.globalAlpha = 0.88;
      ctx.drawImage(cyanOrb, f.x - s / 2, f.y - s / 2, s, s);
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(205, 252, 255, 0.96)';
      ctx.beginPath();
      ctx.arc(f.x, f.y, Math.max(1.4, f.r * 0.5), 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(95, 229, 255, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(f.x, f.y, (9 + f.r * 1.7) * pulse, 0, TAU);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

function drawBosses() {
  for (const boss of S.bosses.values()) drawBossOne(boss);
}

function drawBossOne(boss) {
  if (!boss) return;
  if (!bossSpriteReady && !spriteReady) return;
  const sprite = bossTinted();
  if (!sprite) return;
  if (!inView(boss.x, boss.y, boss.size * 1.4)) return;

  // 红色压迫光晕
  const aura = ctx.createRadialGradient(boss.x, boss.y, boss.size * 0.35, boss.x, boss.y, boss.size * 2.1);
  aura.addColorStop(0, 'rgba(255, 70, 70, 0.16)');
  aura.addColorStop(0.55, 'rgba(255, 44, 60, 0.06)');
  aura.addColorStop(1, 'rgba(255, 30, 50, 0)');
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(boss.x, boss.y, boss.size * 2.1, 0, TAU);
  ctx.fill();

  // 冲刺尾迹
  for (let i = 0; i < boss.trail.length; i++) {
    const t = boss.trail[i];
    const a = (i / boss.trail.length) * 0.18;
    ctx.globalAlpha = a;
    ctx.fillStyle = '#ff5151';
    ctx.beginPath();
    ctx.arc(t.x, t.y, boss.size * (0.35 + (i / boss.trail.length) * 0.5), 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // 阴影
  ctx.globalAlpha = 0.3;
  ctx.fillStyle = '#160207';
  ctx.beginPath();
  ctx.ellipse(boss.x + 10, boss.y + boss.size * 0.9, boss.size * 1.0, boss.size * 0.32, boss.angle, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = 1;

  // 威压圈
  ctx.strokeStyle = `rgba(255, 86, 102, ${0.22 + 0.12 * Math.sin(S.time * 4)})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(boss.x, boss.y, boss.size * 1.28, 0, TAU);
  ctx.stroke();

  const wag = Math.sin(boss.wag) * 0.23;
  drawFishSprite(sprite, boss.x, boss.y, boss.angle, boss.size, wag, 1, {
    glow: false,
    color: '#ff3d3d',
    dash: false,
    rot: boss.visRot,
    mirror: boss.visMirror,
  });
}

function drawAllFish() {
  const list = [...S.players.values()].filter((p) => inView(p.x, p.y, 140));
  list.sort((a, b) => a.y - b.y);
  for (const p of list) drawOneFish(p);
}

function drawOneFish(p) {
  if (!spriteReady) return;
  const isSelf = p.id === S.selfId;
  const sprite = tinted(p.color);
  if (!sprite) return;
  const x = isSelf && S.pred.init ? S.pred.x : p.x;
  const y = isSelf && S.pred.init ? S.pred.y : p.y;
  const angle = isSelf && S.pred.init ? S.pred.angle : p.angle;
  const speed = isSelf ? Math.hypot(S.pred.vx, S.pred.vy) : p.speed;
  const dashing = isSelf ? performance.now() < S.pred.dashUntil : p.dash;
  const alpha = p.alive ? 1 : 0.2;

  // 阴影
  ctx.globalAlpha = p.alive ? 0.28 : 0.1;
  ctx.fillStyle = '#000914';
  ctx.beginPath();
  ctx.ellipse(x + 4, y + p.size * 0.92, p.size * 0.95, p.size * 0.3, angle, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = 1;

  // 冲刺尾迹
  if (p.trail.length > 1) {
    for (let i = 0; i < p.trail.length; i++) {
      const t = p.trail[i];
      const a = (i / p.trail.length) * 0.16;
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color || '#4d6bfe';
      ctx.beginPath();
      ctx.arc(t.x, t.y, p.size * (0.45 + (i / p.trail.length) * 0.5), 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // 大鱼光晕 / 自己高亮
  if (isSelf || dashing || p.level >= 7) {
    const r = p.size * (dashing ? 2.7 : 2.1);
    const gg = ctx.createRadialGradient(x, y, p.size * 0.4, x, y, r);
    const col = isSelf ? '255,255,255' : '86,144,255';
    gg.addColorStop(0, `rgba(${col},${dashing ? 0.14 : 0.09})`);
    gg.addColorStop(0.5, `rgba(${col},0.035)`);
    gg.addColorStop(1, `rgba(${col},0)`);
    ctx.fillStyle = gg;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }

  // 自身定位环
  if (isSelf) {
    ctx.globalAlpha = 0.32 + 0.12 * Math.sin(S.time * 2.2);
    ctx.strokeStyle = '#dff6ff';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(x, y, p.size * 1.28, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  const wagAmp = 0.06 + Math.min(0.38, speed / 700);
  const wag = Math.sin(p.wag) * wagAmp;

  const skinId = isSelf ? currentSkinId() : (S.skins.get(p.id) || 'deepseek');
  // 只有真的在游动时才逐帧播放；静止时停在一帧上，不切换造型。
  const moving = isSelf
    ? (S.input.moving || speed > 18)
    : (p.moving !== false && speed > 18);
  const humanDrawn = skinId === 'human'
    && drawHumanSkin(p, x, y, alpha, { dash: dashing, rot: p.visRot, mirror: p.visMirror, moving });
  if (!humanDrawn) {
    drawFishSprite(sprite, x, y, angle, p.size, wag, alpha, {
      glow: isSelf || dashing || p.level >= 7,
      color: p.color,
      dash: dashing,
      rot: p.visRot,
      mirror: p.visMirror,
    });
  }

  // 无敌闪烁
  if (p.invuln && p.alive) {
    ctx.globalAlpha = 0.22 + 0.14 * Math.sin(S.time * 8 + p.id);
    ctx.strokeStyle = '#c8f2ff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, p.size * 1.18, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

/*
 * 拟人版皮肤：按 120ms 一帧循环播放。
 * 素材原图面朝左；朝右时用 scale(-1,1) 整体镜像（和原版鱼同一套朝向规则）。
 * 冲刺时切「跑」的那组帧，普通游动切「游」的那组帧。
 */
function drawHumanSkin(p, x, y, alpha, opts = {}) {
  const images = skinImages.get('human');
  if (!images || !images.swim) {
    ensureSkinImages('human').catch(() => {});
    return false;
  }
  const set = images.swim;   // 冲刺不换造型，始终用同一组游泳帧
  const elapsed = S.time * 1000 + (p.id || 0) * 90;
  // 静止时固定第一帧，不播放动画。
  const frame = opts.moving ? skinFrameAt(set, SKIN_FRAME_MS, elapsed) : set[0];
  if (!frame) return false;

  // 拟人版比原版鱼画得稍大一点，视觉上更有存在感。
  const w = p.size * 3.55;
  const h = w * (frame.height / frame.width);
  const bob = opts.moving ? Math.sin(S.time * 2.6 + (p.id || 0)) * p.size * 0.05 : 0;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(opts.rot || 0);
  if (opts.mirror) ctx.scale(-1, 1);
  ctx.globalAlpha = alpha;
  ctx.drawImage(frame, -w / 2, -h / 2 + bob, w, h);
  ctx.restore();
  ctx.globalAlpha = 1;
  return true;
}

function drawFishSprite(sprite, x, y, angle, size, wag, alpha, opts = {}) {
  if (!sprite) return;  const w = size * 2.85;
  const h = w;
  const split = -0.205 * w;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(opts.rot || 0);
  if (opts.mirror) ctx.scale(-1, 1);
  ctx.globalAlpha = alpha;

  if (opts.glow) {
    ctx.shadowColor = opts.color || '#5b83ff';
    ctx.shadowBlur = size * (opts.dash ? 1.15 : 0.62);
  }

  // 尾巴（左侧，绕根部摆动）
  ctx.save();
  ctx.translate(split, 0);
  ctx.rotate(wag);
  ctx.translate(-split, 0);
  ctx.beginPath();
  ctx.rect(-w / 2 - 4, -h / 2 - 4, split + w / 2 + 7, h + 8);
  ctx.clip();
  ctx.drawImage(sprite, -w / 2, -h / 2, w, h);
  ctx.restore();

  // 身体 / 鱼头
  ctx.save();
  ctx.beginPath();
  ctx.rect(split - 4, -h / 2 - 4, w / 2 - split + 8, h + 8);
  ctx.clip();
  ctx.drawImage(sprite, -w / 2, -h / 2, w, h);
  ctx.restore();

  ctx.restore();
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;
}

function drawEffects() {
  for (const e of S.effects) {
    const a = clamp(e.life / e.maxLife, 0, 1);
    if (e.type === 'dot') {
      ctx.globalAlpha = a * 0.9;
      ctx.fillStyle = e.color;
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.r * (0.5 + a * 0.8), 0, TAU);
      ctx.fill();
    } else if (e.type === 'bubble') {
      ctx.globalAlpha = a * 0.72;
      ctx.strokeStyle = e.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.r, 0, TAU);
      ctx.stroke();
    } else if (e.type === 'ring') {
      ctx.globalAlpha = a * 0.7;
      ctx.strokeStyle = e.color;
      ctx.lineWidth = e.width || 1.4;
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.r + (1 - a) * e.grow, 0, TAU);
      ctx.stroke();
    } else if (e.type === 'text') {
      ctx.globalAlpha = a;
      ctx.fillStyle = e.color;
      ctx.font = `700 ${e.size || 14}px "PingFang SC","Microsoft YaHei",sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(e.text, e.x, e.y);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }
  }
  ctx.globalAlpha = 1;
}

function drawNameTags() {
  const fontScale = 1;
  for (const p of S.players.values()) {
    if (!p.init) continue;
    if (!p.alive && p.id !== S.selfId) continue;
    if (!inView(p.x, p.y, 100)) continue;
    const sx = (p.x - S.cam.x) * S.cam.zoom + S.w / 2 + S.cam.sx;
    const sy = (p.y - S.cam.y) * S.cam.zoom + S.h / 2 + S.cam.sy;
    const isSelf = p.id === S.selfId;
    const top = sy - p.size * S.cam.zoom * 1.18 - 17 * fontScale;
    if (top < -30 || top > S.h + 20) continue;
    const name = isSelf ? `你 · ${nameOf(p.id)}` : nameOf(p.id);
    const lv = p.alive ? `Lv.${p.level}` : '重生';
    const selfLevel = S.players.get(S.selfId)?.level || S.pred.level || 1;
    const danger = p.level > selfLevel;
    const smaller = p.level < selfLevel;
    ctx.font = '600 11px "PingFang SC","Microsoft YaHei",sans-serif';
    const nameW = ctx.measureText(name).width;
    ctx.font = '700 8px "PingFang SC","Microsoft YaHei",sans-serif';
    const lvW = ctx.measureText(lv).width;
    const pad = 6;
    const gap = 5;
    const total = pad * 2 + lvW + gap + nameW;
    const bx = sx - total / 2;
    const bh = 19;

    ctx.globalAlpha = p.alive ? 0.94 : 0.6;
    ctx.fillStyle = 'rgba(2, 15, 29, 0.72)';
    ctx.strokeStyle = isSelf
      ? 'rgba(255, 224, 150, 0.55)'
      : danger
        ? 'rgba(255, 120, 140, 0.36)'
        : 'rgba(106, 174, 235, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, top - bh, total, bh, 9);
    else ctx.rect(bx, top - bh, total, bh);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isSelf ? '#ffd479' : danger ? '#ff8b98' : smaller ? '#7bffc4' : '#7e9cff';
    ctx.font = '700 8px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(lv, bx + pad, top - bh / 2 + 0.5);
    ctx.fillStyle = isSelf ? '#ffffff' : '#c9dff1';
    ctx.font = '600 11px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText(name, bx + pad + lvW + gap, top - bh / 2 + 0.5);
    ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = 1;
  }
}

function drawBossTags() {
  for (const boss of S.bosses.values()) drawBossTag(boss);
}

function drawBossTag(boss) {
  if (!boss || !inView(boss.x, boss.y, 120)) return;
  const sx = (boss.x - S.cam.x) * S.cam.zoom + S.w / 2 + S.cam.sx;
  const sy = (boss.y - S.cam.y) * S.cam.zoom + S.h / 2 + S.cam.sy;
  const top = sy - boss.size * S.cam.zoom * 1.08 - 24;
  if (top < -40 || top > S.h + 20) return;
  const label = '巨型鱼 · 追猎中';
  ctx.font = '700 11px "PingFang SC","Microsoft YaHei",sans-serif';
  const tw = ctx.measureText(label).width;
  const bw = tw + 24;
  const bh = 23;
  ctx.globalAlpha = 0.96;
  ctx.fillStyle = 'rgba(45, 7, 16, 0.86)';
  ctx.strokeStyle = 'rgba(255, 104, 116, 0.6)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(sx - bw / 2, top - bh, bw, bh, 11);
  else ctx.rect(sx - bw / 2, top - bh, bw, bh);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#ff9b9b';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, sx, top - bh / 2 + 0.5);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.globalAlpha = 1;
}

function drawBossIndicators() {
  for (const boss of S.bosses.values()) drawBossIndicator(boss);
}

function drawBossIndicator(boss) {
  if (!boss) return;
  if (inView(boss.x, boss.y, boss.size * 0.5)) return;
  const dx = (boss.x - S.cam.x) * S.cam.zoom;
  const dy = (boss.y - S.cam.y) * S.cam.zoom;
  const maxX = Math.max(120, S.w / 2 - 76);
  const maxY = Math.max(120, S.h / 2 - 90);
  const t = 1 / Math.max(Math.abs(dx) / maxX, Math.abs(dy) / maxY, 1);
  const x = S.w / 2 + dx * t;
  const y = S.h / 2 + dy * t;
  const angle = Math.atan2(dy, dx);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.globalAlpha = 0.9;
  ctx.fillStyle = '#ff5666';
  ctx.shadowColor = '#ff3344';
  ctx.shadowBlur = 16;
  ctx.beginPath();
  ctx.moveTo(13, 0);
  ctx.lineTo(-5, -7);
  ctx.lineTo(-2, 0);
  ctx.lineTo(-5, 7);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.globalAlpha = 0.8;
  ctx.fillStyle = '#ffb1b1';
  ctx.font = '700 9px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('巨型鱼', x - Math.cos(angle) * 34, y - Math.sin(angle) * 34);
  ctx.textAlign = 'left';
  ctx.globalAlpha = 1;
}

function drawCursor() {
  if (S.mouse.touch || (S.w < 900 && navigator.maxTouchPoints > 0) || matchMedia('(pointer: coarse)').matches) return;
  if (!S.mouse.has || !S.mouse.inside || S.mode !== 'game') return;
  const x = S.mouse.x;
  const y = S.mouse.y;
  const now = performance.now();
  const sinceDash = now - S.pred.lastDash;
  const ready = sinceDash >= S.cfg.dashCd && S.pred.stamina >= S.cfg.dashCost;
  const dashProgress = clamp(sinceDash / S.cfg.dashCd, 0, 1);
  ctx.globalAlpha = 0.42;
  ctx.strokeStyle = ready ? 'rgba(150, 245, 255, 0.85)' : 'rgba(160, 190, 215, 0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(x, y, 9, 0, TAU);
  ctx.stroke();
  ctx.globalAlpha = 0.8;
  ctx.fillStyle = ready ? '#9ff1ff' : '#8fa7b9';
  ctx.beginPath();
  ctx.arc(x, y, 1.6, 0, TAU);
  ctx.fill();
  if (!ready) {
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = '#d0e7f7';
    ctx.beginPath();
    ctx.arc(x, y, 13, -Math.PI / 2, -Math.PI / 2 + TAU * dashProgress);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function viewBounds(pad = 0) {
  const hw = S.w / 2 / S.cam.zoom + pad;
  const hh = S.h / 2 / S.cam.zoom + pad;
  return { x0: S.cam.x - hw, x1: S.cam.x + hw, y0: S.cam.y - hh, y1: S.cam.y + hh };
}

function inView(x, y, pad = 0) {
  const hw = S.w / 2 / S.cam.zoom + pad;
  const hh = S.h / 2 / S.cam.zoom + pad;
  return Math.abs(x - S.cam.x) < hw && Math.abs(y - S.cam.y) < hh;
}

/* ------------------------------------------------------------------ */
/* HUD                                                                 */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 面板避让：鱼游到面板下面时，面板自动半透明                        */
/* ------------------------------------------------------------------ */

const FADE_PANELS = ['hud', 'board', 'miniWrap', 'feed'];
const panelFade = {
  rects: null,
  rectsAt: 0,
  lastAt: 0,
  faded: new Set(),
};

function panelRects() {
  // 面板有入场动画/尺寸变化，缓存只留 700ms，避免用旧位置判定。
  if (panelFade.rects && performance.now() - panelFade.rectsAt < 700) return panelFade.rects;
  const out = [];
  for (const id of FADE_PANELS) {
    const el = $(id);
    if (!el || el.classList.contains('hide')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    out.push({ el, r });
  }
  panelFade.rects = out;
  panelFade.rectsAt = performance.now();
  return out;
}

function invalidatePanelRects() {
  panelFade.rects = null;
  panelFade.rectsAt = 0;
}

/* 圆（鱼）与矩形（面板）是否相交 */
function circleHitsRect(cx, cy, rad, r) {
  const nx = clamp(cx, r.left, r.right);
  const ny = clamp(cy, r.top, r.bottom);
  return Math.hypot(cx - nx, cy - ny) <= rad;
}

function updatePanelFade(now) {
  if (S.mode !== 'game') {
    if (panelFade.faded.size) {
      for (const el of panelFade.faded) el.classList.remove('faded');
      panelFade.faded.clear();
    }
    invalidatePanelRects();
    return;
  }
  if (now - panelFade.lastAt < 70) return;
  panelFade.lastAt = now;

  const x = S.pred.init ? S.pred.x : S.cam.x;
  const y = S.pred.init ? S.pred.y : S.cam.y;
  const sx = (x - S.cam.x) * S.cam.zoom + S.w / 2 + S.cam.sx;
  const sy = (y - S.cam.y) * S.cam.zoom + S.h / 2 + S.cam.sy;
  const rad = Math.max(16, (S.pred.size || 20) * S.cam.zoom * 1.7);

  const hit = new Set();
  for (const item of panelRects()) {
    if (circleHitsRect(sx, sy, rad, item.r)) hit.add(item.el);
  }
  for (const el of panelFade.faded) {
    if (!hit.has(el)) el.classList.remove('faded');
  }
  for (const el of hit) el.classList.add('faded');
  panelFade.faded = hit;
}

function updateUI(dt) {
  S.uiTimer += dt;
  S.boardTimer += dt;
  S.miniTimer += dt;
  if (S.uiTimer > 0.09) {
    S.uiTimer = 0;
    updateHud();
    updateDeathUI();
    updateBossWarning();
    updateNetPill();
  }
  if (S.boardTimer > 0.72) {
    S.boardTimer = 0;
    updateBoard();
  }
  if (S.miniTimer > 0.1) {
    S.miniTimer = 0;
    drawMinimap();
  }
  if (S.feedDirty) {
    S.feedDirty = false;
    renderFeed();
  }
}

function selfFish() {
  return S.players.get(S.selfId);
}

function updateHud() {
  const p = selfFish();
  if (!p) return;
  const roster = S.roster.get(S.selfId);
  const name = (roster && roster.name) || p.name || S.name;
  const level = p.level || S.pred.level || 1;

  $('playerName').textContent = name;
  $('levelBadge').textContent = `Lv.${level}`;
  $('levelText').textContent = `Lv.${level}`;
  $('staminaBar').style.width = `${clamp(S.pred.stamina, 0, 100)}%`;
  if (level !== S.lastHudLevel) {
    S.lastHudLevel = level;
    queueLastLevelSave(level);
  }
  const dash = $('dashBtn');
  if (dash) {
    const ready = S.pred.stamina >= (S.cfg.dashCost || 32);
    dash.classList.toggle('cool', !ready);
    $('dashCost').textContent = ready ? `${S.cfg.dashCost || 32}` : Math.ceil(S.pred.stamina);
  }
}

function updateBossWarning() {
  const el = $('bossWarning');
  const count = S.bosses.size;
  if (!count) {
    el.classList.add('hide');
    return;
  }
  el.classList.remove('hide');
  $('bossTime').textContent = count > 1 ? `${count} 条追猎中` : '追猎中';
}

function updateNetPill() {
  if (!S.connected) return;
  if (Date.now() - S.lastStateAt > 4500) {
    setNet('warn', '信号弱');
  } else if (S.ping) {
    paintPing();
  } else {
    setNet('', '在线');
  }
}

function paintPing() {
  if (!S.ping) { setNet('', '在线'); return; }
  const cls = S.ping < 100 ? '' : S.ping < 200 ? 'warn' : 'bad';
  setNet(cls, `${S.ping}ms`);
}

function setNet(cls, text) {
  const el = $('netpill');
  el.classList.remove('warn', 'bad');
  if (cls) el.classList.add(cls);
  $('nettext').textContent = text;
}

function updateBoard() {
  const sorted = [...S.players.values()]
    .filter((p) => p.level)
    .sort((a, b) => (b.level - a.level) || nameOf(a.id).localeCompare(nameOf(b.id), 'zh-CN'));
  const ranked = sorted.map((p, i) => ({ p, rank: i + 1 }));
  let rows = ranked.slice(0, 8);
  const selfRank = ranked.find((r) => r.p.id === S.selfId);
  if (selfRank && selfRank.rank > 8) {
    rows = [...ranked.slice(0, 7), selfRank];
  }
  const humans = S.roster.size;
  $('humanCount').textContent = `${humans} 位玩家`;
  if (!rows.length) {
    $('rankList').innerHTML = '<li class="rank-empty">等待玩家…</li>';
    return;
  }
  const sig = rows.map((r) => `${r.p.id}:${r.rank}:${r.p.level}:${r.p.alive ? 1 : 0}:${nameOf(r.p.id)}`).join('|') + `:${S.selfId}`;
  if (sig === S.boardSig) return;
  S.boardSig = sig;
  $('rankList').innerHTML = rows.map(({ p, rank }) => {
    const isSelf = p.id === S.selfId;
    const dead = p.alive ? '' : ' is-dead';
    const cls = `rank-row${isSelf ? ' is-self' : ''}${dead}`;
    return `<li class="${cls}">
      <span class="rank">${rank}</span>
      <span class="rank-name">${esc(nameOf(p.id))}</span>
      <span class="rank-lv">Lv.${p.level}</span>
    </li>`;
  }).join('');
}

function renderFeed() {
  const el = $('feed');
  if (!S.feed.length) {
    el.innerHTML = '';
    el.classList.add('hide');
    return;
  }
  el.classList.remove('hide');
  el.innerHTML = S.feed.map((f) => `<div class="feed-item${f.self ? ' is-self' : ''}">${f.html}</div>`).join('');
}

function drawMinimap() {
  if (S.mode !== 'game') return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const w = 188;
  const h = 138;
  if (mini.width !== w * dpr) {
    mini.width = w * dpr;
    mini.height = h * dpr;
    mini.style.width = `${w}px`;
    mini.style.height = `${h}px`;
  }
  mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  mctx.clearRect(0, 0, w, h);
  const pad = 5;
  const sx = (w - pad * 2) / S.world.w;
  const sy = (h - pad * 2) / S.world.h;
  mctx.fillStyle = 'rgba(3, 18, 34, 0.65)';
  mctx.fillRect(pad, pad, w - pad * 2, h - pad * 2);
  mctx.strokeStyle = 'rgba(88, 171, 235, 0.16)';
  mctx.lineWidth = 1;
  mctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

  for (const p of S.players.values()) {
    if (!p.alive) continue;
    const x = pad + p.x * sx;
    const y = pad + p.y * sy;
    const self = p.id === S.selfId;
    mctx.fillStyle = self ? '#ffffff' : (p.color || '#4d6bfe');
    mctx.globalAlpha = self ? 1 : 0.7;
    mctx.beginPath();
    mctx.arc(x, y, self ? 2.6 : 1.8, 0, TAU);
    mctx.fill();
    if (self) {
      mctx.strokeStyle = '#ffd479';
      mctx.lineWidth = 1;
      mctx.beginPath();
      mctx.arc(x, y, 4.2, 0, TAU);
      mctx.stroke();
    }
  }
  mctx.globalAlpha = 1;
  for (const boss of S.bosses.values()) {
    const bx = pad + boss.x * sx;
    const by = pad + boss.y * sy;
    mctx.fillStyle = '#ff5666';
    mctx.globalAlpha = 0.9;
    mctx.beginPath();
    mctx.arc(bx, by, 3.2, 0, TAU);
    mctx.fill();
    mctx.strokeStyle = 'rgba(255, 86, 102, 0.55)';
    mctx.lineWidth = 1;
    mctx.beginPath();
    mctx.arc(bx, by, 6, 0, TAU);
    mctx.stroke();
  }
  mctx.globalAlpha = 1;
  const vw = S.w / S.cam.zoom * sx;
  const vh = S.h / S.cam.zoom * sy;
  mctx.strokeStyle = 'rgba(143, 215, 255, 0.28)';
  mctx.lineWidth = 0.8;
  mctx.strokeRect(
    pad + (S.cam.x - S.w / 2 / S.cam.zoom) * sx,
    pad + (S.cam.y - S.h / 2 / S.cam.zoom) * sy,
    vw, vh,
  );
}

/* ------------------------------------------------------------------ */
/* 死亡 / 弹窗 / 提示                                                   */
/* ------------------------------------------------------------------ */

function showDeath(killer, boss, respawnMs) {
  if (S.modalOpen) hideHelp();
  const duration = Math.max(500, respawnMs || S.cfg.respawnMs);
  S.death.killer = killer;
  S.death.boss = !!boss;
  S.death.duration = duration;
  S.death.until = performance.now() + duration;
  S.death.visible = true;
  $('deathKiller').textContent = killer;
  $('deathDetail').textContent = boss
    ? '巨型鱼会锁定猎物，直到吃掉一条鱼才离开。1-3 级不掉级，4-9 级掉 1 级，10 级及以上掉 2 级。'
    : '1-3 级不掉级，4-9 级掉 1 级，10 级及以上掉 2 级。躲开等级比你高的鱼。';
  $('death').classList.remove('hide');
  $('respawnNum').textContent = Math.max(0, Math.round(duration / 1000));
  $('respawnBar').style.transform = 'scaleX(1)';
  S.cam.shake = Math.max(S.cam.shake, 16);
  S.input.moving = false;
}

function hideDeath() {
  S.death.visible = false;
  $('death').classList.add('hide');
}

function updateDeathUI() {
  if (!S.death.visible) return;
  const remain = Math.max(0, S.death.until - performance.now());
  $('respawnNum').textContent = Math.max(0, Math.round(remain / 1000));
  $('respawnBar').style.transform = `scaleX(${clamp(remain / S.death.duration, 0, 1)})`;
}

function showToast(text, gold = false) {
  const el = $('toast');
  el.textContent = text;
  el.classList.toggle('gold', gold);
  el.classList.add('show');
  if (S.toastTimer) clearTimeout(S.toastTimer);
  S.toastTimer = setTimeout(() => el.classList.remove('show'), 2300);
}

function showFatal(text) {
  $('fatalText').textContent = text;
  $('fatal').classList.remove('hide');
  setNet('bad', '未连接');
  if (S.mode === 'menu') {
    $('startBtn').disabled = false;
    setMenuStatus(text, 'bad');
  }
}

function setMenuStatus(text, cls) {
  const el = $('menuStatus');
  el.textContent = text;
  el.classList.remove('bad', 'good');
  if (cls) el.classList.add(cls);
}

function showHelp() {
  if (S.mode !== 'game') return;
  S.modalOpen = true;
  S.input.moving = false;
  $('helpModal').classList.remove('hide');
}

function hideHelp() {
  S.modalOpen = false;
  $('helpModal').classList.add('hide');
}

/* ------------------------------------------------------------------ */
/* 声音                                                                */
/* ------------------------------------------------------------------ */

function audioCtx() {
  if (!S.sound) return null;
  if (!S.audio) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    S.audio = new AC();
  }
  if (S.audio.state === 'suspended') S.audio.resume().catch(() => {});
  return S.audio;
}

function tone(freq, to, dur, type = 'sine', vol = 0.035, delay = 0) {
  const ac = audioCtx();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (to && to !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function playDash() {
  tone(210, 80, 0.16, 'triangle', 0.028);
  tone(380, 180, 0.1, 'sine', 0.012);
}

function playEat() {
  const now = performance.now();
  if (now - S.lastEatSound < 90) return;
  S.lastEatSound = now;
  tone(620, 880, 0.07, 'sine', 0.018);
}

function playKill() {
  tone(300, 460, 0.16, 'triangle', 0.035);
  tone(460, 690, 0.18, 'sine', 0.025, 0.08);
}

function playDeath() {
  tone(160, 48, 0.7, 'sawtooth', 0.03);
  tone(90, 40, 0.8, 'sine', 0.04, 0.04);
}

function playLevel() {
  tone(523, 523, 0.12, 'sine', 0.025);
  tone(659, 659, 0.12, 'sine', 0.025, 0.1);
  tone(784, 784, 0.24, 'sine', 0.03, 0.2);
}

function playBoss() {
  tone(72, 36, 0.9, 'sawtooth', 0.038);
  tone(140, 58, 0.65, 'triangle', 0.026, 0.08);
}

function toggleSound() {
  S.sound = !S.sound;
  localStorage.setItem('bluefish_sound', S.sound ? '1' : '0');
  $('soundBtn').textContent = S.sound ? '♪' : '×';
  $('soundBtn').style.opacity = S.sound ? '1' : '0.55';
  if (S.sound) {
    audioCtx();
    tone(660, 660, 0.08, 'sine', 0.02);
  }
}

/* ------------------------------------------------------------------ */
/* 菜单 / 连接状态                                                     */
/* ------------------------------------------------------------------ */

async function checkHealth() {
  if (S.mode !== 'menu' || S.connecting) return;
  try {
    const res = await fetch(apiUrl('/api/health'), { cache: 'no-store' });
    if (!res.ok) throw new Error('bad');
    const data = await res.json();
    if (S.mode !== 'menu') return;
    const humans = data.humans || 0;
    setMenuStatus(
      humans > 0
        ? `深海在线 · ${humans} 位玩家正在游`
        : '深海很安静 · 成为第一条下潜的鱼',
      'good',
    );
  } catch (_) {
    if (S.mode === 'menu') setMenuStatus('深海信号有点远，仍然可以试试下潜', '');
  }
}

/* Toy account, cloud save and resume level helpers. */


/* Toy account, cloud save and resume level. */
let toySaveTimer = 0;
let toySavedLevel = 0;

async function loadResumeFromStore(store, toyObj) {
  try {
    const levels = store && Array.isArray(store.levels) ? store.levels : [];
    let best = 0;
    for (const value of levels) {
      const v = Number(value);
      if (Number.isFinite(v) && v > best) best = v;
    }
    if (best <= 0 && toyObj && typeof toyObj.getCloudStorage === 'function') {
      const data = await toyObj.getCloudStorage(['lastLevel']);
      const raw = data ? data.lastLevel : null;
      const v = Number(raw);
      if (Number.isFinite(v) && v > best) best = v;
    }
    if (!(best > 0)) return 1;
    const tenth = Math.round(best * 0.1);
    return tenth > 0 ? Math.min(tenth, 30) : 1;
  } catch (err) {
    return 1;
  }
}
async function loadToyResumeLevel() {
  return loadResumeFromStore(S.toyStore, window.toy);
}

function queueLastLevelSave(level) {
  if (!window.toy || !S.toyProfile || !level) return;
  if (level === toySavedLevel) return;
  clearTimeout(toySaveTimer);
  toySaveTimer = setTimeout(async () => {
    try {
      await toy.setCloudStorage({ lastLevel: String(level) });
      toySavedLevel = level;
    } catch (err) {
      /* ignore */
    }
  }, 900);
}

async function uniqueToyName(base, openId) {
  const clean = String(base || 'B站玩家').replace(/[\u0000-\u001f\u007f<>`]/g, '').trim().slice(0, 8) || 'B站玩家';
  const suffix = String(openId || Math.floor(1000 + Math.random() * 9000)).slice(-4).toUpperCase();
  const candidates = [clean, `${clean.slice(0, 7)}·${suffix}`, `${clean.slice(0, 6)}·${suffix}${Math.floor(Math.random() * 9)}`];
  for (const name of candidates) {
    try {
      const res = await fetch(apiUrl(`/api/name-check?name=${encodeURIComponent(name)}`), { cache: 'no-store' });
      const data = await res.json();
      if (!data || data.available !== false) return name;
    } catch (err) {
      return name;
    }
  }
  return `${clean.slice(0, 6)}${Math.floor(100 + Math.random() * 900)}`;
}

async function ensureToySession(profile) {
  const accountId = profile.toyOpenId || `nick:${profile.nickname || 'player'}`;
  const safeText = 'ok';

  // 只需 1 次 POST 即可拿到票据：服务器内部生成一次性 challenge 并立即消费，
  // 把首次入场的 2 次 HTTP 压到 1 次，缩短等待时间。
  const res = await fetch(apiUrl('/api/toy/session'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      profile: {
        nickname: profile.nickname,
        avatar: profile.avatar || '',
        toyOpenId: accountId,
        safeText,
      },
      safeText,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 429) throw new Error((data && data.error) || '请求过于频繁，请等几秒再试');
  if (res.status === 403) {
    const why = (data && data.error) || '拒绝';
    throw new Error(`入口未授权：${location.origin} · ${why}`);
  }
  if (!res.ok || !data || !data.ok || !data.ticket) {
    throw new Error((data && data.error) || '验证不通过');
  }
  S.ticket = data.ticket;
  S.refreshToken = data.refresh;
  S.ticketExp = data.exp;
  startTicketRefresh();
  return data;
}

function startTicketRefresh() {
  clearInterval(S.ticketTimer);
  S.ticketTimer = setInterval(async () => {
    if (!S.refreshToken || !S.toyProfile) return;
    try {
      const res = await fetch(apiUrl('/api/toy/refresh'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: S.refreshToken }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.ok && data.ticket) {
        S.ticket = data.ticket;
        S.ticketExp = data.exp;
      }
    } catch (err) {
      /* 网络抖动时保留旧票据，下一轮再试 */
    }
  }, 60000);
}

async function toyProfileOrGuest() {
  if (!window.toy || typeof toy.getUserProfile !== 'function') {
    throw new Error('请从 B站 Toy 内打开');
  }
  const profile = await toy.getUserProfile();
  if (!profile || !profile.nickname) throw new Error('验证不通过');
  S.toyProfile = profile;
  document.body.classList.add('toy-mode');
  $('toyProfile').classList.remove('hide');
  $('toyAvatar').src = profile.avatar || '';
  $('toyNick').textContent = profile.nickname;
  return profile;
}

async function startToyDive() {
  if (S.connecting || S.checkingName) return;
  if (S.sound) audioCtx();
  S.checkingName = true;
  $('startBtn').disabled = true;
  setMenuStatus(S.toyProfile ? '正在准备下一次下潜…' : '正在验证身份…', '');
  try {
    const profile = await toyProfileOrGuest();
    const accountId = profile.toyOpenId || `nick:${profile.nickname || 'player'}`;
    const [resumeLevel, name] = await Promise.all([
      loadToyResumeLevel(),
      uniqueToyName(profile.nickname, accountId),
    ]);
    S.toyResumeLevel = resumeLevel;

    // 清掉上一轮残留的半开连接：否则 connect() 会因为 S.ws 已存在而直接返回，
    // hello 永远发不出去，服务端只能等 18 秒超时踢人。
    if (S.mode === 'menu' && S.ws && !S.connected) {
      try { S.ws.close(4002, 'stale'); } catch (_) { /* ignore */ }
      S.ws = null;
    }

    // 先换票、再连 WS：避免「WS 已连上但还没票」的空占位，
    // 那会让服务端把你当成未验证玩家，18 秒后超时踢人（表现为空场 + 验证不通过）。
    await ensureToySession(profile);
    if (S.mode === 'menu') connect(name);
    else connect(name, true);
    tryFlushHello(name);
    setMenuStatus(`以 ${profile.nickname} 的身份下潜 · 初始 Lv.${S.toyResumeLevel}`, 'good');
    S.checkingName = false;
  } catch (err) {
    S.checkingName = false;
    $('startBtn').disabled = false;
    setMenuStatus((err && err.message) || '验证不通过', 'bad');
  }
}

/* ---------------- 容器：默认沉浸 + 安全区 ---------------- */

/*
 * 按 Toy SDK 文档实现：
 *   isSupport('setContainerMode') → setContainerMode() → onContainerChange() 确认
 * setContainerMode 的 Promise 只是「已调用」，真实结果看 onContainerChange。
 */
const container = {
  supported: null,
  wanted: true,          // 游戏默认要沉浸
  pendingMode: null,     // 正在等待确认的目标状态
  confirmed: false,
  lastTry: 0,
  tries: 0,
  state: null,
  sentAt: 0,
  off: null,
};

function setImmersionButton(visible) {
  const btn = document.getElementById('fullscreenBtn');
  if (!btn) return;
  btn.classList.toggle('hide', !visible);
}

function applyContainerState(state) {
  if (state && typeof state === 'object') container.state = state;
  const s = container.state;

  if (s && s.safeArea) {
    const root = document.documentElement;
    const set = (name, value) => {
      const v = Number(value) || 0;
      root.style.setProperty(name, `${Math.round(v)}px`);
    };
    set('--safe-top', s.safeArea.top);
    set('--safe-right', s.safeArea.right);
    set('--safe-bottom', s.safeArea.bottom);
    set('--safe-left', s.safeArea.left);
  }

  // 收到与目标一致的状态：确认成功。
  if (s && container.pendingMode) {
    const target = container.pendingMode;
    if ((target.immersive === undefined || s.immersive === target.immersive)
      && (target.orientation === undefined || s.orientation === target.orientation)) {
      container.pendingMode = null;
      container.confirmed = true;
      container.tries = 0;
      setImmersionButton(false);
      return;
    }
  }

  // 容器把沉浸关掉了（权限弹窗返回、被系统重置等）：默认仍要沉浸，再申请一次。
  if (s && s.immersive === false && container.wanted) {
    // 刚发出申请时可能先收到旧的「非沉浸」状态，给它一点生效时间，避免连发。
    if (container.sentAt && Date.now() - container.sentAt < 1500) return;
    container.confirmed = false;
    setImmersionButton(true);
    scheduleImmersive();
  }
}

async function containerSupport() {
  if (container.supported !== null) return container.supported;
  if (!window.toy || typeof toy.setContainerMode !== 'function') {
    container.supported = false;
    return false;
  }
  if (typeof toy.isSupport === 'function') {
    try {
      container.supported = await toy.isSupport('setContainerMode');
    } catch (_) {
      container.supported = false;
    }
  } else {
    container.supported = true;
  }
  return container.supported;
}

async function ensureImmersive(force) {
  if (!container.wanted) return;
  const ok = await containerSupport();
  if (!ok) {
    // 不支持容器能力：页面本身已 fixed 铺满，只是系统栏不会隐藏。
    setImmersionButton(false);
    return;
  }
  const now = Date.now();
  if (!force && now - container.lastTry < 1200) return;
  if (container.tries >= 10) return;
  container.lastTry = now;
  container.tries++;

  container.pendingMode = { immersive: true };
  container.sentAt = now;
  try {
    await toy.setContainerMode(container.pendingMode);
    // 这里不判断成功，等 onContainerChange 回报。
  } catch (_) {
    container.pendingMode = null;
  }
}

let immersiveTimer = 0;
function scheduleImmersive() {
  clearTimeout(immersiveTimer);
  immersiveTimer = setTimeout(() => {
    const s = container.state;
    // 已经确认沉浸、或正在等待生效，就不再重复申请。
    if (container.confirmed && s && s.immersive === true) return;
    if (container.pendingMode) return;
    ensureImmersive(true);
  }, 300);
}

function setupFullscreen() {
  if (!window.toy) return;

  const btn = document.createElement('button');
  btn.id = 'fullscreenBtn';
  btn.className = 'hover-btn hide';
  btn.type = 'button';
  btn.setAttribute('aria-label', '进入沉浸模式');
  btn.title = '进入沉浸模式';
  btn.textContent = '⛶';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    container.tries = 0;
    container.lastTry = 0;
    ensureImmersive();
  });
  document.body.appendChild(btn);

  if (typeof toy.onContainerChange === 'function') {
    try {
      // 订阅后会先收到一次当前完整状态。
      container.off = toy.onContainerChange((state) => applyContainerState(state));
    } catch (_) { /* ignore */ }
  }

  // 主动读一次，避免首屏安全区晚一拍；已经收到推送状态就不覆盖。
  if (typeof toy.getContainerState === 'function') {
    Promise.resolve()
      .then(() => toy.getContainerState())
      .then((state) => {
        if (!container.state) applyContainerState(state);
      })
      .catch(() => {});
  }

  // 启动即申请沉浸。
  ensureImmersive();

  // 部分客户端要求在手势里才能变更容器，首次点击再确认一次。
  const onFirstGesture = () => {
    document.removeEventListener('pointerdown', onFirstGesture, true);
    if (!container.confirmed) ensureImmersive();
  };
  document.addEventListener('pointerdown', onFirstGesture, true);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !container.confirmed) scheduleImmersive();
  });
}

/* ------------------------------------------------------------------ */
/* 战绩截图                                                            */
/* ------------------------------------------------------------------ */

const CARD_W = 1080;
const CARD_H = 1440;
const CARD_FONT = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Source Han Sans SC", system-ui, sans-serif';
let cardQrCache = null;
let cardQrTried = false;

async function toySupports(name) {
  if (!window.toy || typeof toy.isSupport !== 'function') return false;
  try { return !!(await toy.isSupport(name)); } catch (_) { return false; }
}

function cardRoundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

async function cardQrImage() {
  if (cardQrTried) return cardQrCache;
  cardQrTried = true;
  if (!(await toySupports('getQrCode'))) return null;
  try {
    const res = await toy.getQrCode({ size: 260 });
    const raw = res && (res.base64 || res.url);
    if (!raw) return null;
    const img = await loadImage(raw);
    cardQrCache = img;
    return img;
  } catch (_) {
    return null;
  }
}

function cardDateText() {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p2(d.getMonth() + 1)}.${p2(d.getDate())}`;
}

/* 画一张 1080×1440 的战绩图 */
async function buildShareCard() {
  const cv = document.createElement('canvas');
  cv.width = CARD_W;
  cv.height = CARD_H;
  const g = cv.getContext('2d');
  const level = Math.max(1, Math.round(S.pred.level || 1));
  const nickname = (S.name || (S.toyProfile && S.toyProfile.nickname) || '一条鱼').slice(0, 16);

  // 背景
  const bg = g.createLinearGradient(0, 0, 0, CARD_H);
  bg.addColorStop(0, '#031a2f');
  bg.addColorStop(0.42, '#062a4b');
  bg.addColorStop(1, '#010912');
  g.fillStyle = bg;
  g.fillRect(0, 0, CARD_W, CARD_H);

  // 中央海光
  const glow = g.createRadialGradient(CARD_W / 2, 470, 30, CARD_W / 2, 470, CARD_W * 0.72);
  glow.addColorStop(0, 'rgba(96, 180, 255, 0.36)');
  glow.addColorStop(0.45, 'rgba(60, 130, 230, 0.14)');
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, CARD_W, CARD_H);

  // 气泡
  for (let i = 0; i < 26; i++) {
    const bx = ((i * 397) % CARD_W);
    const by = 260 + ((i * 541) % (CARD_H - 420));
    const br = 6 + (i % 5) * 7;
    g.fillStyle = `rgba(160, 226, 255, ${0.05 + (i % 4) * 0.02})`;
    g.beginPath();
    g.arc(bx, by, br, 0, Math.PI * 2);
    g.fill();
  }

  // 边框
  g.strokeStyle = 'rgba(126, 184, 255, 0.30)';
  g.lineWidth = 3;
  cardRoundRect(g, 30, 30, CARD_W - 60, CARD_H - 60, 42);
  g.stroke();

  g.textAlign = 'center';

  // 顶部小字
  g.fillStyle = 'rgba(150, 205, 255, 0.78)';
  g.font = `600 34px ${CARD_FONT}`;
  g.fillText('深 海 吞 噬 · B站 Toy', CARD_W / 2, 132);

  // 标题
  g.fillStyle = 'rgba(236, 248, 255, 0.98)';
  g.font = `800 82px ${CARD_FONT}`;
  g.fillText('蓝色大肥鱼', CARD_W / 2, 232);

  // 鱼
  const fishW = 520;
  const fishCX = CARD_W / 2;
  const fishCY = 500;

  // 鱼下面先铺一层柔光，深蓝鱼在深蓝背景上才看得清
  const spot = g.createRadialGradient(fishCX, fishCY, 40, fishCX, fishCY, 390);
  spot.addColorStop(0, 'rgba(168, 224, 255, 0.34)');
  spot.addColorStop(0.55, 'rgba(120, 190, 255, 0.14)');
  spot.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = spot;
  g.beginPath();
  g.ellipse(fishCX, fishCY, 390, 300, 0, 0, Math.PI * 2);
  g.fill();

  g.save();
  g.shadowColor = 'rgba(150, 215, 255, 0.75)';
  g.shadowBlur = 70;
  if (currentSkinId() === 'human' && skinImages.get('human')) {
    const img = skinImages.get('human').swim[0];
    if (img) {
      const h = fishW * (img.height / img.width);
      g.drawImage(img, fishCX - fishW / 2, fishCY - h / 2, fishW, h);
    }
  } else {
    const base = tinted('#9dc0ff');
    if (base) g.drawImage(base, fishCX - fishW / 2, fishCY - fishW / 2, fishW, fishW);
  }
  g.restore();

  // 主文案
  g.fillStyle = 'rgba(214, 236, 255, 0.92)';
  g.font = `600 64px ${CARD_FONT}`;
  g.fillText('我在《蓝色大肥鱼》', CARD_W / 2, 880);

  g.save();
  g.shadowColor = 'rgba(95, 229, 255, 0.7)';
  g.shadowBlur = 46;
  g.fillStyle = '#d9f4ff';
  g.font = `800 148px ${CARD_FONT}`;
  g.fillText(`玩到了 Lv.${level}`, CARD_W / 2, 1050);
  g.restore();

  // 昵称
  g.fillStyle = 'rgba(170, 205, 235, 0.85)';
  g.font = `600 44px ${CARD_FONT}`;
  g.fillText(`${nickname} · 体型 ${Math.round(S.pred.size || 0)}`, CARD_W / 2, 1140);

  // 二维码
  const qr = await cardQrImage();
  if (qr) {
    const qs = 236;
    const qx = (CARD_W - qs) / 2;
    const qy = 1192;
    g.fillStyle = 'rgba(255, 255, 255, 0.94)';
    cardRoundRect(g, qx - 14, qy - 14, qs + 28, qs + 28, 20);
    g.fill();
    g.drawImage(qr, qx, qy, qs, qs);
    g.fillStyle = 'rgba(150, 200, 240, 0.75)';
    g.font = `600 30px ${CARD_FONT}`;
    g.fillText('扫码一起下潜', CARD_W / 2, qy + qs + 46);
  }

  // 底部日期
  g.fillStyle = 'rgba(120, 165, 205, 0.6)';
  g.font = `500 28px ${CARD_FONT}`;
  g.fillText(cardDateText(), CARD_W / 2, CARD_H - 52);

  return cv;
}

function downloadCard(dataUrl, filename) {
  try {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } catch (_) {
    return false;
  }
}

async function captureShareCard() {
  const btn = $('shotBtn');
  if (btn) btn.disabled = true;
  try {
    showToast('正在生成战绩图…', false);
    const cv = await buildShareCard();
    const dataUrl = cv.toDataURL('image/png');
    const level = Math.max(1, Math.round(S.pred.level || 1));
    const filename = `bluefish-Lv${level}.png`;

    if (await toySupports('saveImageToAlbum')) {
      // App 内：直接进相册（base64 上限 5MB，1080×1440 PNG 通常 1-2MB）
      await toy.saveImageToAlbum({ base64Data: dataUrl, hintMsg: '保存你的战绩图到相册' });
      showToast(`已保存到相册 · Lv.${level}`, true);
    } else if (downloadCard(dataUrl, filename)) {
      showToast(`已生成图片，开始下载 · Lv.${level}`, true);
    } else {
      showToast('当前环境无法保存图片', true);
    }
  } catch (err) {
    const msg = err && err.message ? String(err.message).replace(/^\[ToySDK\]\s*/, '') : '未知错误';
    showToast(`生成失败：${msg}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function setupUI() {
  if (window.toy) document.body.classList.add('toy-mode');
  const stored = localStorage.getItem('bluefish_name');
  $('nameInput').value = stored || randomName();
  $('soundBtn').textContent = S.sound ? '♪' : '×';
  $('soundBtn').style.opacity = S.sound ? '1' : '0.55';

  // 调试探针：仅在 ?dbg=1 时挂到 window。
  if (location.search.includes('dbg=1')) {
    window.__toyDebug = {
      load: () => loadToyResumeLevel(),
      state: () => ({ profile: !!S.toyProfile, resume: S.toyResumeLevel, sent: S.sentLevel, level: S.pred.level }),
    };
  }

  $('startBtn').addEventListener('click', startToyDive);

  $('nameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('startBtn').click();
  });

  $('helpBtn').addEventListener('click', showHelp);
  $('helpClose').addEventListener('click', hideHelp);
  $('helpOk').addEventListener('click', hideHelp);
  $('helpModal').addEventListener('click', (e) => {
    if (e.target === $('helpModal')) hideHelp();
  });

  // 皮肤面板
  $('skinBtn').addEventListener('click', openSkinModal);
  $('skinClose').addEventListener('click', closeSkinModal);
  $('skinModal').addEventListener('click', (e) => {
    if (e.target === $('skinModal')) closeSkinModal();
  });

  // 关注检测窗口
  $('followClose').addEventListener('click', closeFollowModal);
  $('followModal').addEventListener('click', (e) => {
    if (e.target === $('followModal')) closeFollowModal();
  });
  $('followGo').addEventListener('click', openAuthorSpace);
  $('followRecheck').addEventListener('click', () => { runUnlockCheck(); });
  $('followDone').addEventListener('click', () => { runUnlockCheck(); });
  $('likeBtn').addEventListener('click', () => {
    openDemoVideo();
    $('followHint').textContent = '点完赞后回来点「两项都完成了」重新检测。';
  });
  $('demoBtn').addEventListener('click', openDemoVideo);

  $('soundBtn').addEventListener('click', toggleSound);

  $('shotBtn').addEventListener('click', captureShareCard);

  $('exitBtn').addEventListener('click', leaveGame);
  $('brandHome').addEventListener('click', (e) => {
    e.preventDefault();
    leaveGame();
  });

  $('retryBtn').addEventListener('click', () => {
    $('fatal').classList.add('hide');
    S.blocked = false;
    if (S.mode === 'game') {
      connect(S.name, true);
    } else {
      const name = $('nameInput').value.trim() || randomName();
      connect(name);
    }
  });

  setInterval(() => {
    if (S.mode === 'menu' && !S.connecting) checkHealth();
  }, 16000);
}

/* ------------------------------------------------------------------ */
/* 主循环                                                              */
/* ------------------------------------------------------------------ */

function loop(now) {
  const dt = clamp((now - S.lastFrame) / 1000, 0, 0.05) || 0.016;
  S.lastFrame = now;
  S.fps = lerp(S.fps, 1 / Math.max(dt, 0.001), 0.05);
  update(dt);
  render();
  updateUI(dt);
  updatePanelFade(now);
  requestAnimationFrame(loop);
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

function boot() {
  // 只把「手机 / 小屏触摸设备」当移动端。
  // 触屏笔记本（宽屏 + 触摸）仍按桌面处理，不显示摇杆和冲刺按钮。
  const touchable = navigator.maxTouchPoints > 0;
  const mobileUA = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|Windows Phone/i.test(navigator.userAgent);
  S.isMobile = mobileUA || (touchable && innerWidth <= 820);
  loadSkinStateLocal();
  // 后台确认一次「是不是作者本人」，用于皮肤名称显示。
  refreshAuthorStatus().catch(() => {});
  resize();
  setupSprite();
  setupInput();
  setupJoystick();
  setupDashButton();
  setupFullscreen();
  setupUI();
  initWorldDecor();
  initDemoFish();
  initScreenSpecks();
  const start = $('menu');
  start.classList.remove('hide');
  setMenuStatus('点击进入，和玩家一起下潜', '');
  checkHealth();
  setInterval(checkHealth, 15000);
  // 云端记住解锁状态与当前皮肤；换设备也能直接切换。
  loadSkinStateCloud();
  if (currentSkinId() === 'human') {
    ensureSkinImages('human').catch(() => {
      S.skin = 'deepseek';
      localStorage.setItem(SKIN_KEY, 'deepseek');
      applySkinClass();
    });
  }
  requestAnimationFrame((t) => {
    S.lastFrame = t;
    loop(t);
  });
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') queueLastLevelSave(S.pred.level);
  });
  window.addEventListener('beforeunload', () => {
    queueLastLevelSave(S.pred.level);
    if (S.ws) {
      try { S.ws.close(1000, 'bye'); } catch (_) { /* ignore */ }
    }
  });
  if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
    window.__bfTest = { S, showDeath, hideDeath };
  }
}

boot();
