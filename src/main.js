import * as THREE from 'three';
import { makeAnimal, animateWalk, makeNameTag } from './scene/models.js';
import { initStart } from './ui/start.js';
import { buildWorld, colliders, ISLAND_R } from './scene/world.js';
import { initFx, updateFx, initAudio } from './scene/fx.js';
import { createGame } from './game/game.js';
import { input, initInput } from './ui/input.js';
import { ui, updateHud, $ } from './ui/hud.js';
import * as net from './net.js';
import QRCode from 'qrcode';
import '../style.css';

const SCREEN = new URLSearchParams(location.search).has('screen');
// AI defenders simulated by the leader: ?bots=3 (projector: B adds, N removes)
let BOTS = Math.max(0, Math.min(12, parseInt(new URLSearchParams(location.search).get('bots'), 10) || 0));

const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#bfe6ff');
scene.fog = new THREE.Fog('#bfe6ff', 30, 65);
if (SCREEN) scene.fog = new THREE.Fog('#bfe6ff', 70, 120);

const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
const CAM_OFFSET = new THREE.Vector3(0, 15, 10);
const CAM_PORTRAIT = new THREE.Vector3(0, 19, 13);

const hemi = new THREE.HemisphereLight('#fffaf0', '#7fb069', 1.6);
const sun = new THREE.DirectionalLight('#fff1d6', 1.6);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 1, far: 60 });
sun.shadow.bias = -0.0005;
scene.add(hemi, sun, sun.target);

buildWorld(scene);
initFx(scene);

const game = createGame(scene, ui);
window.game = game; // handy for debugging and for the net layer

// ---------- player ----------
let player = null;
const me = { x: 0, z: 5, face: Math.PI, moving: 0 };

function spawnPlayer(kind, profile = window.playerProfile || {}) {
  if (player) scene.remove(player.root);
  player = makeAnimal(kind, { accent: profile.accent || undefined });
  if (profile.name) player.root.add(makeNameTag(profile.name));
  scene.add(player.root);
}

// ---------- other players ----------
const remotes = new Map(); // id -> { a, x, z, tx, tz, face, kind, accent, name }
function upsertRemote(id, x, z, face, kind, accent, name) {
  if (!kind || id === net.myId) return;
  let r = remotes.get(id);
  if (r && (r.kind !== kind || r.accent !== accent || r.name !== name)) { scene.remove(r.a.root); r = null; }
  if (!r) {
    const a = makeAnimal(kind, { accent: accent || undefined });
    if (name) a.root.add(makeNameTag(name));
    scene.add(a.root);
    r = { a, x, z, tx: x, tz: z, face, kind, accent, name };
    remotes.set(id, r);
  }
  r.tx = x; r.tz = z; r.face = face;
}
function dropRemote(id) {
  const r = remotes.get(id);
  if (r) { scene.remove(r.a.root); remotes.delete(id); }
  game.others.delete(id);
}
function updateRemotes(dt, t) {
  for (const r of remotes.values()) {
    const dx = r.tx - r.x, dz = r.tz - r.z;
    const k = Math.min(1, dt * 8);
    r.x += dx * k; r.z += dz * k;
    r.a.root.position.set(r.x, 0, r.z);
    r.a.root.rotation.y = r.face;
    animateWalk(r.a, t, Math.hypot(dx, dz) > 0.05 ? 1 : 0);
  }
}

// ---------- networking ----------
const q = net.q;
function myInput() {
  const p = window.playerProfile || {};
  return { x: q(me.x), z: q(me.z), f: q(me.face), k: p.kind, a: p.accent || '', n: p.name || '', h: game.myHits };
}
function setupNet() {
  game.players = () => net.playerCount() + game.bots.length;
  game.setBots(BOTS);
  const syncMode = () => {
    if (!net.isOnline()) game.mode = 'solo';
    else if (net.isLeader()) { if (game.mode === 'client') game.becomeLeader(); else game.mode = 'leader'; }
    else game.mode = 'client';
  };
  syncMode();
  net.onLeaderChange(syncMode);
  net.onPlayers((list) => {
    const ids = new Set(list.map((p) => p.id));
    for (const id of [...remotes.keys()]) if (!ids.has(id) && !id.startsWith('bot-')) dropRemote(id);
    renderScreenBoard(list);
  });
  // leader: everyone else's position + damage reports
  net.onInputs((id, d) => {
    if (id === net.myId || !d) return;
    game.others.set(id, { x: d.x, z: d.z });
    upsertRemote(id, d.x, d.z, d.f, d.k, d.a, d.n);
    game.applyRemoteHits(id, d.h);
  });
  // clients: world state from the leader
  net.onSnapshot((s) => {
    game.applySnapshot(s);
    for (const [id, x, z, f, k, a, n] of s.p || []) upsertRemote(id, x, z, f, k, a, n);
    if (s.kb) game.killsBy = s.kb; // mirror screens show the host's scoreboard
    const inSnap = new Set((s.p || []).map((e) => e[0]));
    for (const id of [...remotes.keys()]) if (id.startsWith('bot-') && !inSnap.has(id)) dropRemote(id);
  });
  game.onGameOver = () => {
    if (SCREEN) setTimeout(refreshFame, 2500);
    if (!net.isLeader()) return;
    if (!net.getPlayers().some((p) => !p.screen)) return; // bots-only demo rounds don't go to the Hall of Fame
    const list = net.getPlayers().filter((p) => !p.screen);
    net.saveRun({
      wave: game.wave, treatsLeft: 0, maxPlayers: list.length,
      defenders: list.map((p) => ({
        nickname: p.nickname, animal: p.animal,
        bops: p.id === net.myId ? game.kills : (game.killsBy[p.id] || 0),
      })),
    });
  };
}
// pause the world when no one is playing; restart from wave 1 when someone joins
let emptyFor = 0;
function idleCheck(dt) {
  if (game.mode !== 'leader' || !net.isOnline()) return;
  const active = net.getPlayers().filter((p) => !p.screen).length + game.bots.length;
  if (active === 0) {
    emptyFor += dt;
    if (emptyFor > 3 && game.phase !== 'idle') game.toIdle();
  } else {
    emptyFor = 0;
    if (game.phase === 'idle') game.start(game.kind);
  }
}

let screenReady = false;
function netTick() {
  if (!net.isOnline()) return;
  // a fresh screen must not broadcast its empty world over a running game while it catches up
  if (SCREEN && !screenReady && net.getPlayers().length > 1) return;
  if (net.isLeader()) {
    const snap = game.snapshot();
    const p = window.playerProfile || {};
    snap.kb = { ...game.killsBy };
    if (!SCREEN && player) snap.kb[net.myId] = game.kills;
    snap.p = [];
    if (!SCREEN && player) snap.p.push([net.myId, q(me.x), q(me.z), q(me.face), p.kind, p.accent || '', p.name || '']);
    for (const [id, r] of remotes) if (!id.startsWith('bot-')) snap.p.push([id, q(r.tx), q(r.tz), q(r.face), r.kind, r.accent || '', r.name || '']);
    for (const b of game.bots) snap.p.push([b.id, q(b.x), q(b.z), q(b.face), b.kind, b.accent, b.name]);
    net.sendSnapshot(snap);
  } else if (player) {
    net.sendInput(myInput());
  }
}

// ---------- projector screen (/?screen): overview + QR + defenders ----------
async function startScreen() {
  game.noPlayer = true;
  $('start').classList.add('hidden');
  // keep ?room= so several venues/screens can run separate games side by side
  const joinUrl = location.origin + location.pathname + (net.ROOM !== 'main' ? `?room=${encodeURIComponent(net.ROOM)}` : '');
  const box = document.createElement('div');
  box.id = 'screen-board';
  box.innerHTML = `<div class="qr"><canvas id="qr"></canvas><b>Scan to join!</b><small>${joinUrl.replace(/^https?:\/\//, '')}</small></div>
    <div class="board"><h3>🧺 Picnic Defenders</h3><div id="sb-role"></div><div id="sb-wave"></div><div id="sb-players"></div><ol id="sb-list"></ol></div>
    <div class="board fame"><h3>🏆 Hall of Fame</h3><div id="sb-best">Loading…</div><ol id="sb-fame"></ol></div>`;
  document.body.appendChild(box);
  QRCode.toCanvas($('qr'), joinUrl, { width: 220, margin: 1, color: { dark: '#5b4636', light: '#fffaf0' } });
  // join as a mirror first, catch up with the running game, then take over as host without a reset
  const gotSnap = new Promise((r) => net.onSnapshot(() => r()));
  await net.connect({ screen: true, animal: 'cat', nickname: 'Screen' });
  setupNet();
  game.start('cat');
  await Promise.race([gotSnap, new Promise((r) => setTimeout(r, 2500))]);
  await new Promise((r) => setTimeout(r, 300));
  screenReady = true;
  net.updateMe({ ready: true });
  refreshFame();
  setInterval(refreshFame, 20000);
}
// all-time records from Postgres (runs + top_defenders view)
async function refreshFame() {
  if (!$('sb-best')) return;
  const [runs, defs] = await Promise.all([net.topRuns(1), net.topDefenders(5)]);
  const best = runs[0];
  $('sb-best').textContent = best
    ? `Best run: wave ${best.wave_reached} with ${best.max_players} defender${best.max_players === 1 ? '' : 's'}`
    : 'No runs yet. Be the first!';
  const esc = (v) => String(v).replace(/[<>&]/g, '');
  $('sb-fame').innerHTML = defs.map((d) => `<li>${esc(d.nickname)} <b>${d.bops} 🦝</b></li>`).join('');
}
function renderScreenBoard(list) {
  if (!SCREEN || !$('sb-players')) return;
  const ps = list.filter((p) => !p.screen);
  $('sb-players').textContent = `👥 ${ps.length} defender${ps.length === 1 ? '' : 's'} online`;
}
function botRows() {
  const known = new Set();
  const rows = [];
  for (const b of game.bots) { known.add(b.id); rows.push({ n: b.name, a: b.kind, k: game.killsBy[b.id] || 0 }); }
  // mirror screens only know bots from snapshots
  for (const [id, r] of remotes) if (id.startsWith('bot-') && !known.has(id)) rows.push({ n: r.name, a: r.kind, k: game.killsBy[id] || 0 });
  return rows;
}
function syncBots() {
  // leader: draw bots locally and broadcast them like players
  for (const b of game.bots) upsertRemote(b.id, b.x, b.z, b.face, b.kind, b.accent, b.name);
  if (game.mode !== 'client') {
    const ids = new Set(game.bots.map((b) => b.id));
    for (const id of [...remotes.keys()]) if (id.startsWith('bot-') && !ids.has(id)) dropRemote(id);
  }
}
function updateScreenBoard() {
  if (!SCREEN || !$('sb-list')) return;
  $('sb-role').textContent = (net.isLeader() ? '📺 Host screen' : '🪞 Mirror screen')
    + (net.ROOM !== 'main' ? ` · room ${net.ROOM}` : '');
  $('sb-wave').textContent = game.phase === 'idle' ? '💤 Waiting for defenders… scan the QR!'
    : game.phase === 'wave' ? `Wave ${game.wave} · 🧺 ${game.treatsLeft()}/12`
    : game.phase === 'over' ? `Picnic lost at wave ${game.wave}!` : `Next wave in ${Math.max(0, Math.ceil(game.phaseEnd - game.time))}s · 🧺 ${game.treatsLeft()}/12`;
  const rows = net.getPlayers().filter((p) => !p.screen)
    .map((p) => ({ n: p.nickname, a: p.animal, k: game.killsBy[p.id] || 0 }))
    .concat(botRows())
    .sort((a, b) => b.k - a.k).slice(0, 8);
  const em = { cat: '🐱', dog: '🐶', frog: '🐸', bunny: '🐰' };
  $('sb-list').innerHTML = rows.map((r) => `<li>${em[r.a] || '🐾'} ${r.n.replace(/[<>&]/g, '')} <b>${r.k} 🦝</b></li>`).join('');
}

function movePlayer(dt) {
  const mag = Math.min(1, Math.hypot(input.x, input.z));
  me.moving += ((mag > 0.05 ? 1 : 0) - me.moving) * Math.min(1, dt * 10);
  if (mag > 0.05) {
    const sp = game.stats.speed;
    me.x += input.x * sp * dt;
    me.z += input.z * sp * dt;
    let diff = Math.atan2(input.x, input.z) - me.face;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    me.face += diff * Math.min(1, dt * 14);
  }
  for (const c of colliders) {
    const dx = me.x - c.x, dz = me.z - c.z, d = Math.hypot(dx, dz), min = c.r + 0.45;
    if (d < min && d > 0.0001) { me.x = c.x + (dx / d) * min; me.z = c.z + (dz / d) * min; }
  }
  const d = Math.hypot(me.x, me.z);
  if (d > ISLAND_R - 0.5) { me.x *= (ISLAND_R - 0.5) / d; me.z *= (ISLAND_R - 0.5) / d; }
}

// ---------- loop ----------
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.fov = w < h ? 46 : 40;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

const clock = new THREE.Clock();
const camTarget = new THREE.Vector3(0, 0, 4);
const tmp = new THREE.Vector3();
let boardT = 0;
const DAY = new THREE.Color('#fff1d6'), DUSK = new THREE.Color('#ffc490');
function frame() {
  const dt = Math.min(0.05, clock.getDelta());
  const t = clock.elapsedTime;

  if (SCREEN) {
    camTarget.set(0, 0, 0);
  } else if (player) {
    movePlayer(dt);
    player.root.position.set(me.x, 0, me.z);
    player.root.rotation.y = me.face;
    animateWalk(player, t, me.moving);
    camTarget.lerp(tmp.set(me.x, 0, me.z), Math.min(1, dt * 6));
  } else {
    camTarget.set(Math.sin(t * 0.15) * 4, 0, Math.cos(t * 0.15) * 4);
  }
  idleCheck(dt);
  game.update(dt, me);
  if (game.mode !== 'client') syncBots();
  updateRemotes(dt, t);
  updateFx(dt);
  netTick();
  if (player) updateHud(game, dt);
  if (SCREEN && (boardT -= dt) < 0) { boardT = 0.5; updateScreenBoard(); }

  // warm sunset tint during waves, bright day during breaks
  const dusk = game.phase === 'wave' ? 1 : 0;
  hemi.intensity += ((1.6 - dusk * 0.35) - hemi.intensity) * dt * 2;
  sun.color.lerp(dusk ? DUSK : DAY, Math.min(1, dt * 2));

  const portrait = innerWidth < innerHeight;
  if (SCREEN) camera.position.set(0, 40, 26);
  else camera.position.copy(camTarget).add(portrait ? CAM_PORTRAIT : CAM_OFFSET);
  camera.lookAt(camTarget.x, 0.8, camTarget.z - (portrait ? 1.5 : 0));
  sun.position.set(camTarget.x + 8, 18, camTarget.z + 6);
  sun.target.position.copy(camTarget);

  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ---------- start / restart ----------
const profile = initStart(); // window.playerProfile = { name, kind, accent }
$('play').addEventListener('click', async () => {
  initAudio();
  $('start').classList.add('hidden');
  $('hud').classList.remove('hidden');
  $('xpbar').classList.remove('hidden');
  me.x = (Math.random() - 0.5) * 6; me.z = 5 + Math.random() * 2;
  spawnPlayer(profile.kind);
  game.kind = profile.kind;
  await net.connect({ animal: profile.kind, nickname: profile.name });
  setupNet();
  game.start(profile.kind);
  // came back from an update reload: restore personal progress and position
  const saved = net.restoreAfterReload('me');
  if (saved) {
    const { x, z, ...rest } = saved;
    Object.assign(game, rest);
    if (Number.isFinite(x)) { me.x = x; me.z = z; }
  }
});
// right before an auto-update reload, stash personal progress (this tab only)
net.onBeforeReload(() => {
  if (!player) return;
  net.saveForReload('me', {
    level: game.level, xp: game.xp, need: game.need, stats: game.stats, legends: game.legends,
    kills: game.kills, saves: game.saves, x: me.x, z: me.z,
  });
});
$('restart').addEventListener('click', () => {
  $('over').classList.add('hidden');
  me.x = 0; me.z = 5;
  // in multiplayer the leader restarts the round automatically
  if (game.mode === 'solo') game.reset();
});
if (SCREEN) {
  startScreen();
  addEventListener('keydown', (e) => {
    if (e.key === 'b' || e.key === 'B') BOTS = Math.min(12, BOTS + 1);
    else if (e.key === 'n' || e.key === 'N') BOTS = Math.max(0, BOTS - 1);
    else return;
    game.setBots(BOTS);
    ui.toast(`🤖 ${BOTS} AI defender${BOTS === 1 ? '' : 's'}`);
  });
}
// after an auto-update reload, jump straight back into the game with the saved profile
else if (net.reloadedForUpdate) $('play').click();

initInput(canvas);
requestAnimationFrame(frame);
