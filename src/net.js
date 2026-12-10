// Picnic Defenders — networking over Supabase Realtime (no game server).
//
// Model: the LEADER (prefer the projector laptop opened with /?screen) runs the
// whole simulation (raccoons, treats, damage, waves) and broadcasts snapshots.
// Phones only send their own position/animal/upgrades and render snapshots.
//
// Channels (per room, ?room=xyz, default "main"):
//   picnic:<room>     everyone subscribes: Presence + leader's 'snap' + 'evt'
//   picnic-in:<room>  only the leader subscribes; phones send 'in' via REST
//                     without subscribing, so inputs are NOT fanned out to all.
// Message budget ≈ players*inputHz + players*snapHz per second.
//
// If SUPABASE_URL is not configured, everything works in offline solo mode:
// isLeader() === true and nothing is sent.
//
// Usage (main.js):
//   import * as net from './net.js';
//   await net.connect({ screen: location.search.includes('screen'), animal, nickname });
//   net.onLeaderChange((leader, lastSnap) => { ... take over from lastSnap ... });
//   net.onPlayers((players) => { ... });            // presence list
//   // every frame:
//   if (net.isLeader()) { simulate(); net.sendSnapshot(state); }   // throttled inside
//   else net.sendInput({ x, z, upgrades });                        // throttled inside
//   net.onSnapshot((snap, ageMs) => { ... });        // non-leaders
//   net.onInputs((id, input) => { ... });            // leader: other players' inputs
//   // game over (leader only):  await net.saveRun({ wave, treatsLeft, durationS, defenders })

import { createClient } from '@supabase/supabase-js';

// Public by design (RLS protects the DB). Override with window.PICNIC_SUPABASE = { url, key }.
// VITE_SUPABASE_URL may be a full URL or just the project ref; VITE_SUPABASE_PROJECT_ID also works.
const env = import.meta.env;
const rawUrl = String(env.VITE_SUPABASE_URL || env.VITE_SUPABASE_PROJECT_ID || env.VITE_SUPABASE_PROJECT_REF || '').trim();
const CONFIG = Object.assign({
  url: !rawUrl ? 'https://YOUR-PROJECT.supabase.co'
    : rawUrl.includes('://') ? rawUrl.replace(/\/+$/, '')
    : `https://${rawUrl}.supabase.co`,
  key: String(env.VITE_SUPABASE_ANON_KEY || env.VITE_SUPABASE_KEY || 'YOUR-ANON-KEY').trim(),
}, globalThis.PICNIC_SUPABASE || {});
if (typeof location !== 'undefined' && location.search.includes('netdebug')) {
  console.info('[net] supabase url:', CONFIG.url, 'key set:', !CONFIG.key.includes('YOUR-'));
}

const ONLINE = !CONFIG.url.includes('YOUR-PROJECT');
export const ROOM = (new URLSearchParams(location.search).get('room') || 'main').slice(0, 32);

const INPUT_HZ = 4;
const snapHz = (n) => (n <= 8 ? 5 : n <= 16 ? 4 : n <= 30 ? 3 : 2);

export const myId = (globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)).slice(0, 12);

let sb = null;
let stateCh = null;
let inputCh = null;
let me = null;               // my presence payload
let leaderId = myId;
let players = [];            // [{ id, screen, animal, nickname, joinedAt }]
let lastSnap = null;
let lastSnapAt = 0;
let leaderCount = 0;         // active player count reported by the leader in snapshots
const lastInputAt = new Map(); // leader: playerId -> performance.now() of last input
const ACTIVE_MS = 8000;      // no input for 8s (locked phone, closed tab) → not counted

let pendingInput = null, inputDirty = false;
let pendingSnap = null;
let snapTimer = null, inputTimer = null;

const cbs = { snap: [], inputs: [], players: [], leader: [], event: [] };
const emit = (k, ...a) => cbs[k].forEach((f) => { try { f(...a); } catch (e) { console.error(e); } });

// ---------- public API ----------
export const isOnline = () => ONLINE;
export const isLeader = () => leaderId === myId;
export const getLeaderId = () => leaderId;
export const getPlayers = () => players;
/**
 * Players actually playing right now (excludes the projector screen) — use for wave scaling.
 * Leader: presence ∩ sent input in the last 8s (locked phones / AFK tabs drop out fast).
 * Others: the number the leader put into the last snapshot, so every HUD shows the same value.
 */
export function playerCount() {
  const present = players.filter((p) => !p.screen);
  if (!ONLINE) return 1;
  if (isLeader()) {
    const now = performance.now();
    const active = present.filter((p) => now - (lastInputAt.get(p.id) ?? -1e9) < ACTIVE_MS).length;
    return Math.max(1, active || present.length);
  }
  if (leaderCount && snapshotAgeMs() < 3000) return leaderCount;
  return Math.max(1, present.length);
}
/** For debugging/HUD: { present, active } as seen by this client. */
export function playerStats() {
  const present = players.filter((p) => !p.screen).length;
  return { present, active: playerCount(), leader: isLeader() };
}
export const getLastSnapshot = () => lastSnap;

export const onSnapshot = (cb) => cbs.snap.push(cb);        // (snap, ageMs)
export const onInputs = (cb) => cbs.inputs.push(cb);        // (playerId, input) — leader only
export const onPlayers = (cb) => cbs.players.push(cb);      // (players[])
export const onLeaderChange = (cb) => cbs.leader.push(cb);  // (amLeader, lastSnap)
export const onEvent = (cb) => cbs.event.push(cb);          // (type, payload, fromId)

export async function connect({ screen = false, animal = 'cat', nickname = '' } = {}) {
  me = {
    id: myId,
    screen: !!screen,
    animal,
    nickname: String(nickname || '').slice(0, 16) || animal,
    joinedAt: Date.now(),
    // a screen only claims leadership once it has caught up with the running game (updateMe({ ready: true }))
    ready: !screen,
    build: runningBundle() || 'dev',   // lets the leader see who already runs the new deploy
  };
  players = [me];
  if (!ONLINE) {
    console.info('[net] offline solo mode (set Supabase url/key in src/net.js)');
    emit('players', players);
    watchForUpdates();
    return { online: false, leader: true };
  }

  sb = createClient(CONFIG.url, CONFIG.key, {
    realtime: { params: { eventsPerSecond: 20 } },
  });

  stateCh = sb.channel(`picnic:${ROOM}`, {
    config: { presence: { key: myId }, broadcast: { self: false, ack: false } },
  });
  stateCh
    .on('presence', { event: 'sync' }, onPresenceSync)
    .on('broadcast', { event: 'snap' }, ({ payload }) => {
      if (isLeader() || !payload) return;
      lastSnap = payload.s;
      lastSnapAt = performance.now();
      leaderCount = payload.n | 0;
      emit('snap', payload.s, Math.max(0, Date.now() - payload.t));
    })
    .on('broadcast', { event: 'evt' }, ({ payload }) => {
      if (payload?.type === 'update') { checkForUpdate(); return; }
      emit('event', payload.type, payload.data, payload.from);
    });

  // input channel object is used by everybody for sending; only the leader subscribes
  inputCh = sb.channel(`picnic-in:${ROOM}`, { config: { broadcast: { self: false, ack: false } } });
  inputCh.on('broadcast', { event: 'in' }, ({ payload }) => {
    if (isLeader() && payload?.id) gotInput(payload.id, payload.d);
  });

  await new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    stateCh.subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await stateCh.track(me);
        finish();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.warn('[net] channel', status);
        finish();
      }
    });
    setTimeout(finish, 5000);
  });

  // the very first leader never goes through a leader *change*, so subscribe here too
  if (isLeader() && inputCh.state !== 'joined' && inputCh.state !== 'joining') inputCh.subscribe();
  startTimers();
  watchForUpdates();
  return { online: true, leader: isLeader() };
}

/** Phone → leader. Call every frame; actually sent at INPUT_HZ. Keep it small: {x,z,upgrades?,...} */
export function sendInput(input) {
  pendingInput = input;
  inputDirty = true;
  if (isLeader()) gotInput(myId, input); // leader-phone feeds itself locally
}

/** Leader → everyone. Call every frame; actually sent at snapHz(players). Round numbers to keep it small. */
export function sendSnapshot(state) {
  pendingSnap = state;
  lastSnap = state;
}

/** One-off broadcast to everyone (e.g. 'boss', 'gameover', emotes). Counts toward message budget. */
export function sendEvent(type, data) {
  if (!ONLINE || !stateCh) return;
  stateCh.send({ type: 'broadcast', event: 'evt', payload: { type, data, from: myId } });
}

/** Update my presence fields (e.g. animal or nickname changed). */
export async function updateMe(patch) {
  Object.assign(me, patch);
  if (ONLINE && stateCh) await stateCh.track(me);
}

/** Round to 2 decimals — handy for snapshot coordinates. */
export const q = (v) => Math.round(v * 100) / 100;

// ---------- Postgres ----------
/**
 * Leader calls once on game over.
 * defenders: [{ nickname, animal, bops, treatsReturned }]
 */
export async function saveRun({ wave, treatsLeft = 0, durationS = 0, maxPlayers, defenders = [] }) {
  if (!ONLINE) return null;
  const { data, error } = await sb.from('runs').insert({
    room: ROOM,
    wave_reached: clamp(wave | 0, 1, 500),
    max_players: clamp((maxPlayers ?? playerCount()) | 0, 1, 200),
    treats_left: clamp(treatsLeft | 0, 0, 12),
    duration_s: clamp(durationS | 0, 0, 86400),
  }).select('id').single();
  if (error) { console.warn('[net] saveRun', error); return null; }
  const rows = defenders
    .filter((d) => d && d.nickname)
    .map((d) => ({
      run_id: data.id,
      nickname: String(d.nickname).slice(0, 16),
      animal: ['cat', 'dog', 'frog', 'bunny'].includes(d.animal) ? d.animal : 'cat',
      bops: clamp(d.bops | 0, 0, 100000),
      treats_returned: clamp(d.treatsReturned | 0, 0, 10000),
    }));
  if (rows.length) {
    const { error: e2 } = await sb.from('defenders').insert(rows);
    if (e2) console.warn('[net] saveRun defenders', e2);
  }
  return data.id;
}

/** Best runs: [{ wave_reached, max_players, treats_left, duration_s, created_at }] */
export async function topRuns(limit = 5) {
  if (!ONLINE) return [];
  const { data, error } = await sb.from('runs')
    .select('wave_reached,max_players,treats_left,duration_s,created_at')
    .eq('room', ROOM)
    .order('wave_reached', { ascending: false })
    .order('max_players', { ascending: false })
    .limit(limit);
  if (error) { console.warn('[net] topRuns', error); return []; }
  return data;
}

/** All-time best defenders: [{ nickname, bops, treats_returned, runs }] */
export async function topDefenders(limit = 5) {
  if (!ONLINE) return [];
  const { data, error } = await sb.from('top_defenders').select('*').limit(limit);
  if (error) { console.warn('[net] topDefenders', error); return []; }
  return data;
}

// ---------- internals ----------
function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

function gotInput(id, d) {
  lastInputAt.set(id, performance.now());
  emit('inputs', id, d);
}

function onPresenceSync() {
  const state = stateCh.presenceState();
  const list = [];
  for (const key of Object.keys(state)) {
    const p = state[key][0];
    if (p && p.id) list.push({ id: p.id, screen: !!p.screen, bot: !!p.bot, ready: p.ready !== false, build: p.build || '', animal: p.animal, nickname: p.nickname, joinedAt: p.joinedAt || 0 });
  }
  if (!list.find((p) => p.id === myId)) list.push(me);
  players = list;
  electLeader();
  emit('players', players);
}

// Leader = a screen if any, else earliest joiner; ties broken by id. Same result on every client.
function electLeader() {
  // bots (tools/bots.mjs) can't simulate — never elect them while a real client exists
  const real = players.filter((p) => !p.bot);
  const pri = (p) => (p.screen && p.ready ? 1 : 0); // ready screens first
  const sorted = [...(real.length ? real : players)].sort((a, b) =>
    (pri(b) - pri(a)) || (a.joinedAt - b.joinedAt) || (a.id < b.id ? -1 : 1));
  const next = sorted[0]?.id || myId;
  if (next === leaderId) return;
  const was = isLeader();
  leaderId = next;
  const now = isLeader();
  if (now && !was) {
    inputCh.subscribe();
    console.info('[net] I am the leader now');
  } else if (!now && was) {
    sb.removeChannel(inputCh);
    inputCh = sb.channel(`picnic-in:${ROOM}`, { config: { broadcast: { self: false, ack: false } } });
    inputCh.on('broadcast', { event: 'in' }, ({ payload }) => {
      if (isLeader() && payload?.id) gotInput(payload.id, payload.d);
    });
  }
  if (now !== was) emit('leader', now, lastSnap);
}

function startTimers() {
  clearInterval(inputTimer);
  inputTimer = setInterval(() => {
    if (!inputDirty || !pendingInput || isLeader()) return;
    inputDirty = false;
    // inputCh is not subscribed on non-leaders → supabase-js sends via REST (no fan-out)
    inputCh.send({ type: 'broadcast', event: 'in', payload: { id: myId, d: pendingInput } });
  }, 1000 / INPUT_HZ);

  const tickSnap = () => {
    if (isLeader() && pendingSnap) {
      stateCh.send({ type: 'broadcast', event: 'snap', payload: { t: Date.now(), n: playerCount(), s: pendingSnap } });
      pendingSnap = null;
    }
    snapTimer = setTimeout(tickSnap, 1000 / snapHz(players.length));
  };
  clearTimeout(snapTimer);
  tickSnap();
}

// If the leader vanished without presence noticing yet, snapshots stop; presence
// sync (leave event) will re-elect. Expose staleness so the UI can show "reconnecting…".
export const snapshotAgeMs = () => (lastSnapAt ? performance.now() - lastSnapAt : Infinity);

// ---------- auto-update without interrupting the game ----------
// Compares the bundle referenced by the live index.html with the one this page runs.
// The first client to notice tells the others over Realtime. Then:
//  • non-leaders reload right away (world lives on the leader; they're back in ~1-2s
//    and catch up from the next snapshot; personal progress via saveForReload());
//  • the leader waits until every other player already runs the new build, then reloads;
//    a phone takes over meanwhile (game.becomeLeader) and the screen reclaims leadership
//    once it has caught up (ready flag), so the running wave survives.
const UPDATE_POLL_MS = 20000;
const LEADER_MAX_WAIT_MS = 90000;     // leader reloads anyway after 90s (e.g. stale old-version tabs)
const RELOAD_FLAG = 'pd-reloaded-for-update';
const STASH = 'pd-stash:';
let updateTimer = null, updateFoundAt = 0, updateChecking = false, announced = false, liveBundle = null;

/** true on the first load after an auto-update reload — main.js can skip the start screen */
export const reloadedForUpdate = (() => {
  try { const v = sessionStorage.getItem(RELOAD_FLAG); sessionStorage.removeItem(RELOAD_FLAG); return !!v; } catch { return false; }
})();
let autoReload = true;
/** main.js can take over: setAutoReload(false) + onUpdateAvailable(cb) and call reloadNow() itself */
export const setAutoReload = (v) => { autoReload = !!v; };
const updateCbs = [];
export const onUpdateAvailable = (cb) => updateCbs.push(cb);
const beforeReloadCbs = [];
/** called right before an update reload — stash personal progress here with saveForReload() */
export const onBeforeReload = (cb) => beforeReloadCbs.push(cb);
/** keep a JSON-able value across the update reload (sessionStorage, this tab only) */
export function saveForReload(key, value) {
  try { sessionStorage.setItem(STASH + key, JSON.stringify(value)); } catch { /* private mode */ }
}
/** read (once) what was saved before the update reload, or null */
export function restoreAfterReload(key) {
  try {
    const v = sessionStorage.getItem(STASH + key);
    sessionStorage.removeItem(STASH + key);
    return v ? JSON.parse(v) : null;
  } catch { return null; }
}
export function reloadNow() {
  beforeReloadCbs.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
  try { sessionStorage.setItem(RELOAD_FLAG, '1'); } catch { /* private mode */ }
  location.reload();
}

const bundleOf = (html) => (html.match(/\/assets\/[\w.-]+\.js/) || [])[0] || null;
const runningBundle = () => {
  if (typeof document === 'undefined') return null;
  const el = [...document.querySelectorAll('script[src]')].find((e) => /\/assets\/[\w.-]+\.js/.test(e.src));
  return el ? new URL(el.src).pathname : null;   // null in `vite dev` → feature off
};

export async function checkForUpdate() {
  const mine = runningBundle();
  if (!mine || updateChecking || updateFoundAt) return !!updateFoundAt;
  updateChecking = true;
  try {
    const res = await fetch(`${location.pathname}?_v=${Date.now()}`, { cache: 'no-store' });
    const live = res.ok ? bundleOf(await res.text()) : null;
    if (live && live !== mine) {
      updateFoundAt = performance.now();
      liveBundle = live;
      console.info('[net] new version deployed:', live);
      if (!announced && ONLINE && stateCh) { announced = true; stateCh.send({ type: 'broadcast', event: 'evt', payload: { type: 'update', from: myId } }); }
      updateCbs.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
    }
  } catch { /* offline — try later */ } finally { updateChecking = false; }
  return !!updateFoundAt;
}

function safeToReload() {
  if (!ONLINE || !isLeader()) return true;       // clients hold no world state → reload any time
  const others = players.filter((p) => p.id !== myId && !p.bot);
  if (others.length) {
    // hand the world over: wait until everyone else is already on the new build and caught up
    const now = performance.now();
    const allNew = others.every((p) => p.build === liveBundle && p.ready
      && (p.screen || now - (lastInputAt.get(p.id) ?? -1e9) < 3000)); // back in the game, not on the start screen
    return allNew || performance.now() - updateFoundAt > LEADER_MAX_WAIT_MS;
  }
  // alone (nobody to hand over to): don't kill a running wave
  if (typeof document !== 'undefined' && document.hidden) return true;
  return lastSnap?.ph !== 'wave' || performance.now() - updateFoundAt > LEADER_MAX_WAIT_MS;
}

function watchForUpdates() {
  if (updateTimer || !runningBundle()) return;
  const tick = async () => {
    await checkForUpdate();
    if (updateFoundAt && autoReload && safeToReload()) {
      // small stagger so phones don't all hit Vercel/Realtime in the same instant
      setTimeout(reloadNow, isLeader() ? 500 : Math.random() * 1500);
      return;
    }
    updateTimer = setTimeout(tick, updateFoundAt ? 1000 : UPDATE_POLL_MS + Math.random() * 5000);
  };
  updateTimer = setTimeout(tick, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });
}

// start watching right away — also covers phones still sitting on the start screen
if (typeof document !== 'undefined') watchForUpdates();
