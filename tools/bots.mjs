// Multiplayer load test: N fake phones join the game over Supabase Realtime,
// walk to the nearest raccoon and report hits, exactly like real clients.
//
//   node tools/bots.mjs [count=5] [room=main]
//
// Open the projector first (https://picnic-defenders.vercel.app/?screen, or
// /?screen&room=test with `node tools/bots.mjs 10 test` to keep the real room clean).
// Watch the screen: "👥 N defenders" grows, waves get bigger, bots show up as players.
// Every 2s prints what the network looks like from a phone's point of view.
//
// Config: VITE_SUPABASE_URL (URL or project ref) + VITE_SUPABASE_ANON_KEY
// from the environment, .env.local or .env.
import { readFileSync, existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

for (const f of ['.env.local', '.env']) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const raw = process.env.VITE_SUPABASE_URL || process.env.VITE_SUPABASE_PROJECT_ID || '';
const URL_ = raw.includes('://') ? raw : `https://${raw}.supabase.co`;
const KEY = process.env.VITE_SUPABASE_ANON_KEY || '';
if (!raw || !KEY) { console.error('set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (env or .env.local)'); process.exit(1); }

const COUNT = Math.max(1, Math.min(50, +(process.argv[2] || 5)));
const ROOM = (process.argv[3] || 'main').slice(0, 32);
const ANIMALS = ['cat', 'dog', 'frog', 'bunny'];
const NAMES = ['Mochi', 'Bori', 'Kimchi', 'Dubu', 'Hodu', 'Gami', 'Bingsu', 'Tteok', 'Yuzu', 'Choco'];
const INPUT_HZ = 4, RANGE = 9, HIT_CD = 0.75, SPEED = 5;

let snap = null;
const stats = { snaps: 0, bytes: 0, age: 0, n: 0 };

function makeBot(i) {
  const id = 'bot' + Math.random().toString(36).slice(2, 9);
  const sb = createClient(URL_, KEY);
  const animal = ANIMALS[i % 4];
  const name = `🤖${NAMES[i % NAMES.length]}${i >= NAMES.length ? i : ''}`.slice(0, 16);
  const ang = (i / COUNT) * Math.PI * 2;
  const bot = { id, x: Math.cos(ang) * 3, z: Math.sin(ang) * 3, f: 0, hits: {}, cd: Math.random() * HIT_CD };

  const ch = sb.channel(`picnic:${ROOM}`, { config: { presence: { key: id }, broadcast: { self: false } } });
  if (i === 0) {
    ch.on('broadcast', { event: 'snap' }, ({ payload }) => {
      snap = payload.s;
      stats.snaps++; stats.bytes += JSON.stringify(payload).length;
      stats.age += Math.max(0, Date.now() - payload.t); stats.n = payload.n;
    });
  }
  ch.subscribe(async (s) => {
    if (s === 'SUBSCRIBED') await ch.track({ id, screen: false, bot: true, animal, nickname: name, joinedAt: Date.now() + 1e9 });
    else if (s !== 'CLOSED') console.log(`[${name}] ${s}`);
  });
  const input = sb.channel(`picnic-in:${ROOM}`); // never subscribed → REST, like phones

  bot.step = (dt) => {
    const rs = (snap?.r || []).filter((r) => r[4] !== 2); // [id, variant, x, z, state, hp]
    let best = null, bd = 1e9;
    for (const r of rs) { const d = Math.hypot(r[2] - bot.x, r[3] - bot.z); if (d < bd) { bd = d; best = r; } }
    let tx = Math.cos(ang + Date.now() / 4000) * 3, tz = Math.sin(ang + Date.now() / 4000) * 3; // idle: circle the blanket
    if (best && bd > 4) { tx = best[2]; tz = best[3]; }
    else if (best) { tx = bot.x; tz = bot.z; }
    const dx = tx - bot.x, dz = tz - bot.z, l = Math.hypot(dx, dz);
    if (l > 0.1) { const k = Math.min(1, (SPEED * dt) / l); bot.x += dx * k; bot.z += dz * k; bot.f = Math.atan2(dx, dz); }
    bot.cd -= dt;
    if (best && bd < RANGE && bot.cd <= 0) { bot.cd = HIT_CD; bot.hits[best[0]] = (bot.hits[best[0]] || 0) + 1; }
    const alive = new Set(rs.map((r) => String(r[0])));
    for (const k of Object.keys(bot.hits)) if (!alive.has(k)) delete bot.hits[k];
  };
  bot.send = () => input.send({
    type: 'broadcast', event: 'in',
    payload: { id, d: { x: +bot.x.toFixed(2), z: +bot.z.toFixed(2), f: +bot.f.toFixed(2), k: animal, a: '', n: name, h: { ...bot.hits } } },
  });
  bot.close = () => sb.removeAllChannels();
  return bot;
}

const bots = [];
for (let i = 0; i < COUNT; i++) { bots.push(makeBot(i)); await new Promise((r) => setTimeout(r, 150)); }
console.log(`${COUNT} bots in room "${ROOM}" → ${URL_}. Ctrl+C to stop.`);

setInterval(() => bots.forEach((b) => b.step(0.05)), 50);
setInterval(() => bots.forEach((b) => b.send().catch(() => {})), 1000 / INPUT_HZ);
setInterval(() => {
  const hz = stats.snaps / 2, avg = stats.snaps ? Math.round(stats.age / stats.snaps) : '-';
  const size = stats.snaps ? Math.round(stats.bytes / stats.snaps) : '-';
  const line = snap
    ? `wave ${snap.w} ${snap.ph} | raccoons ${snap.r?.length ?? 0} | treats home ${(snap.t || []).filter((t) => t[0] === 0).length}/12 | leader counts ${stats.n} players`
    : 'no snapshots yet — is the projector (/?screen) open in this room?';
  const msgs = COUNT * INPUT_HZ + hz * (COUNT + 1);
  console.log(`snap ${hz.toFixed(1)}/s, ${size}B, latency ~${avg}ms | ${line} | ≈${Math.round(msgs)} realtime msg/s`);
  stats.snaps = 0; stats.bytes = 0; stats.age = 0;
}, 2000);

process.on('SIGINT', () => { bots.forEach((b) => b.close()); console.log('\nbots left'); setTimeout(() => process.exit(0), 300); });
