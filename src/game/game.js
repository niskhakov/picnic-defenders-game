// Core loop: waves of raccoon thieves, auto-attacks, treats stolen & rescued, berries & upgrades.
import * as THREE from 'three';
import { makeRaccoonBaked, bakedMat, flashMat, part } from '../scene/models.js';
import { ISLAND_R, makeTreat, treatSlots } from '../scene/world.js';
import { burst, sfx } from '../scene/fx.js';
import { mulberry32, waveSize, BASE, WEAPON, RACCOON, PATHS, UPGRADES, LEGENDARY, LEGEND_EVERY } from './config.js';

export { mulberry32, waveSize };

const projGeo = {
  yarn: (m) => part('ball1', '#ff9ecb', [0, 0, 0], [0.2, 0.2, 0.2]),
  ball: (m) => part('ball1', '#d8f25a', [0, 0, 0], [0.18, 0.18, 0.18]),
  bubble: () => {
    const b = new THREE.Mesh(new THREE.IcosahedronGeometry(0.32, 1),
      new THREE.MeshLambertMaterial({ color: '#bff0ff', transparent: true, opacity: 0.65, flatShading: true }));
    return b;
  },
  carrot: () => {
    const g = new THREE.Group();
    g.add(part('cone4', '#ff9a3c', [0, 0, 0], [0.1, 0.45, 0.1], [Math.PI / 2, 0, 0]));
    g.add(part('cone4', '#6cc05c', [0, 0, -0.28], [0.08, 0.15, 0.08], [-Math.PI / 2, 0, 0]));
    return g;
  },
};

export function createGame(scene, ui) {
  const G = {
    phase: 'idle', wave: 0, time: 0, phaseEnd: 0, waveStart: 0,
    raccoons: [], projs: [], berries: [], orbiters: [], queue: [],
    stats: { ...BASE }, kind: 'cat', level: 1, xp: 0, need: 5, kills: 0, saves: 0,
    pendingUpgrades: 0, fireT: 0, nextId: 1, players: () => 1,
    // multiplayer: 'solo' | 'leader' (simulates) | 'client' (renders leader snapshots)
    mode: 'solo', noPlayer: false, myHits: {}, applied: {}, others: new Map(), killsBy: {}, overAt: 0,
    onGameOver: null,
  };
  const q2 = (v) => Math.round(v * 100) / 100;
  const VCODE = ['cub', 'quick', 'chubby', 'boss'];
  const TS = ['home', 'ground', 'carried', 'lost', 'returning'];
  const players = (me) => {
    const list = G.noPlayer ? [] : [me];
    for (const o of G.others.values()) list.push(o);
    for (const b of G.bots) list.push(b);
    return list;
  };
  G.bots = []; // AI defenders, simulated by the leader only

  // treats
  G.treats = treatSlots().map((s, i) => {
    const mesh = makeTreat(s.type);
    mesh.position.set(s.x, 0.09, s.z);
    scene.add(mesh);
    return { i, home: { x: s.x, z: s.z }, x: s.x, z: s.z, mesh, state: 'home', carrier: null, anim: 0 };
  });
  const treatsLeft = () => G.treats.filter((t) => t.state !== 'lost').length;
  G.treatsLeft = treatsLeft;

  function setTreatHome(t) {
    t.state = 'home'; t.carrier = null; t.x = t.home.x; t.z = t.home.z;
    t.mesh.visible = true;
    t.mesh.position.set(t.x, 0.09, t.z);
    t.mesh.rotation.set(0, 0, 0);
  }

  // ---------- waves ----------
  G.start = (kind) => {
    G.kind = kind;
    G.phase = 'break';
    G.phaseEnd = G.time + 3;
    ui.banner('Protect the picnic! 🧺', 2500);
  };

  G.startWave = (wave, seed, players) => {
    G.wave = wave;
    G.phase = 'wave';
    G.waveStart = G.time;
    const r = mulberry32(seed);
    const n = waveSize(wave, players);
    const spread = 10 + wave * 1.5;
    const hpMul = 1 + (wave - 1) * 0.18;
    G.queue = [];
    for (let i = 0; i < n; i++) {
      const v = r();
      const variant = v < 0.18 + Math.min(0.12, wave * 0.02) ? 'quick'
        : (wave >= 2 && v < 0.4) ? 'chubby' : 'cub';
      G.queue.push({ variant, delay: (i / n) * spread + r() * 1.2, path: Math.floor(r() * 4), jitter: r() - 0.5, hpMul });
    }
    if (wave % 5 === 0) {
      G.queue.push({ variant: 'boss', delay: spread * 0.35, path: Math.floor(r() * 4), jitter: 0, hpMul: (1 + players * 0.6) * (wave / 5) });
    }
    G.queue.sort((a, b) => a.delay - b.delay);
    sfx.wave();
    ui.banner(wave % 5 === 0 ? `Wave ${wave} — BOSS RACCOON! 👑` : `Wave ${wave} — raccoons incoming! 🦝`, 2200);
  };

  function endWave() {
    G.phase = 'break';
    G.phaseEnd = G.time + 7;
    // villagers bake 2 more treats between waves
    let regrow = 2;
    for (const t of G.treats) if (t.state === 'lost' && regrow > 0) {
      regrow--; setTreatHome(t);
      burst(t.x, 0.5, t.z, '#ffd36e', 8, 3);
    }
    ui.banner(`Wave ${G.wave} cleared! 🌸 Short break…`, 2500);
  }

  function gameOver() {
    G.phase = 'over';
    G.overAt = G.time;
    ui.gameOver(G.wave, G.kills);
    if (G.onGameOver) G.onGameOver();
  }

  G.reset = () => {
    for (const rc of G.raccoons) scene.remove(rc.root);
    for (const p of G.projs) scene.remove(p.mesh);
    for (const b of G.berries) scene.remove(b.mesh);
    G.raccoons = []; G.projs = []; G.berries = []; G.queue = [];
    G.treats.forEach(setTreatHome);
    G.applied = {}; G.killsBy = {};
    resetLocal();
    G.start(G.kind);
  };
  // nobody is playing: clear the field and wait (leader only; snapshot carries ph:'idle')
  G.toIdle = () => {
    for (const rc of G.raccoons) { scene.remove(rc.root); if (rc.treat) rc.treat = null; }
    for (const p of G.projs) scene.remove(p.mesh);
    G.raccoons = []; G.projs = []; G.queue = [];
    G.treats.forEach(setTreatHome);
    G.applied = {}; G.killsBy = {};
    G.wave = 0;
    G.phase = 'idle';
  };
  function resetLocal() {
    for (const b of G.berries) scene.remove(b.mesh);
    G.berries = [];
    Object.assign(G, { stats: { ...BASE }, level: 1, xp: 0, need: 5, kills: 0, saves: 0, pendingUpgrades: 0, myHits: {}, legends: [] });
    ui.hideUpgrades();
    document.getElementById('over')?.classList.add('hidden');
  }

  // ---------- raccoons ----------
  function spawn(q) {
    const def = RACCOON[q.variant];
    const a = PATHS[q.path] + q.jitter * 0.25;
    const x = Math.cos(a) * (ISLAND_R + 1.5), z = Math.sin(a) * (ISLAND_R + 1.5);
    createRaccoon(G.nextId++, q.variant, x, z, Math.ceil(def.hp * q.hpMul));
  }
  function createRaccoon(id, variant, x, z, hp) {
    const def = RACCOON[variant];
    const { root, mesh } = makeRaccoonBaked(variant);
    root.position.set(x, 0, z);
    scene.add(root);
    const rc = {
      id, variant, root, mesh, x, z, tx: x, tz: z, y: 0, hp, maxHp: hp,
      speed: def.speed * (0.9 + Math.random() * 0.2), radius: def.radius, berries: def.berries,
      state: 'in', target: null, treat: null, kx: 0, kz: 0, vy: 0, hitT: 0, orbCd: 0, bonkT: 0,
    };
    G.raccoons.push(rc);
    return rc;
  }

  function exitPoint(x, z) {
    const ang = Math.atan2(z, x);
    let best = PATHS[0], bd = 9;
    for (const p of PATHS) {
      const d = Math.abs(Math.atan2(Math.sin(ang - p), Math.cos(ang - p)));
      if (d < bd) { bd = d; best = p; }
    }
    return { x: Math.cos(best) * (ISLAND_R + 2), z: Math.sin(best) * (ISLAND_R + 2) };
  }

  function damage(rc, dmg, dx, dz, by = null) {
    if (rc.state === 'bonk') return;
    if (G.mode === 'client') {
      // the leader decides; we only show feedback and report cumulative damage
      rc.hitT = 0.1; rc.myHit = true;
      G.myHits[rc.id] = (G.myHits[rc.id] || 0) + dmg;
      rc.kx += dx * 1.5; rc.kz += dz * 1.5;
      sfx.hit();
      return;
    }
    rc.hp -= dmg;
    rc.hitT = 0.1;
    const kb = rc.variant === 'boss' ? 0.6 : rc.variant === 'chubby' ? 2 : 4.5;
    rc.kx += dx * kb; rc.kz += dz * kb;
    if (rc.hp > 0) { sfx.hit(); return; }
    // bonked! tumble away with stars, drop the loot
    rc.state = 'bonk';
    rc.vy = 7; rc.kx = dx * 5; rc.kz = dz * 5;
    if (by == null) G.kills++; else G.killsBy[by] = (G.killsBy[by] || 0) + 1;
    sfx.bonk();
    burst(rc.x, 1.2, rc.z, '#ffd36e', 10, 5);
    burst(rc.x, 1.2, rc.z, '#ffffff', 5, 3);
    if (rc.treat) {
      const t = rc.treat;
      t.state = 'ground'; t.carrier = null; t.x = rc.x; t.z = rc.z; t.groundAt = G.time;
      t.mesh.position.set(t.x, 0.09, t.z);
      rc.treat = null;
    }
    for (let i = 0; i < rc.berries; i++) dropBerry(rc.x, rc.z);
  }

  function updateRaccoons(dt) {
    for (let i = G.raccoons.length - 1; i >= 0; i--) {
      const rc = G.raccoons[i];
      if (rc.state === 'bonk') {
        rc.bonkT += dt;
        rc.vy -= 20 * dt;
        rc.y += rc.vy * dt;
        rc.x += rc.kx * dt; rc.z += rc.kz * dt;
        rc.root.position.set(rc.x, Math.max(0, rc.y), rc.z);
        rc.mesh.rotation.x -= dt * 14;
        const s = Math.max(0, 1 - Math.max(0, rc.bonkT - 0.6) * 2);
        rc.mesh.scale.setScalar(s);
        if (rc.bonkT > 1.1) { scene.remove(rc.root); G.raccoons.splice(i, 1); }
        continue;
      }
      if (G.mode === 'client') {
        // smooth toward the leader's position
        const dx = rc.tx - rc.x, dz = rc.tz - rc.z;
        const k = Math.min(1, dt * 7);
        rc.x += dx * k + rc.kx * dt; rc.z += dz * k + rc.kz * dt;
        const damp = Math.exp(-7 * dt);
        rc.kx *= damp; rc.kz *= damp;
        rc.root.position.set(rc.x, 0, rc.z);
        if (dx * dx + dz * dz > 0.002) rc.root.rotation.y = Math.atan2(dx, dz);
        const ph = G.time * (8 + rc.speed) + rc.id;
        rc.mesh.position.y = Math.abs(Math.sin(ph)) * 0.15;
        rc.mesh.rotation.z = Math.sin(ph) * 0.12;
        rc.hitT -= dt; rc.orbCd -= dt;
        rc.mesh.material = rc.hitT > 0 ? flashMat : bakedMat;
        const sq = rc.hitT > 0 ? 0.8 : 1;
        rc.mesh.scale.set(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq));
        if (rc.treat) {
          const s = rc.root.scale.x;
          rc.treat.mesh.position.set(rc.x, 2.25 * s + rc.mesh.position.y * s, rc.z);
        }
        continue;
      }
      let tx, tz;
      if (rc.state === 'in') {
        if (!rc.target || (rc.target.state !== 'home' && rc.target.state !== 'ground')) {
          let best = null, bd = 1e9;
          for (const t of G.treats) {
            if (t.state !== 'home' && t.state !== 'ground') continue;
            const d = (t.x - rc.x) ** 2 + (t.z - rc.z) ** 2;
            if (d < bd) { bd = d; best = t; }
          }
          rc.target = best;
        }
        if (!rc.target) { rc.state = 'out'; rc.exit = exitPoint(rc.x, rc.z); }
        else {
          tx = rc.target.x; tz = rc.target.z;
          if (Math.hypot(tx - rc.x, tz - rc.z) < 0.6) {
            const t = rc.target;
            t.state = 'carried'; t.carrier = rc; rc.treat = t; rc.target = null;
            rc.state = 'out'; rc.exit = exitPoint(rc.x, rc.z);
            sfx.steal();
            ui.toast('🦝 A treat was snatched!');
          }
        }
      }
      if (rc.state === 'out') {
        tx = rc.exit.x; tz = rc.exit.z;
        if (Math.hypot(rc.x, rc.z) > ISLAND_R + 1.2) {
          if (rc.treat) { rc.treat.state = 'lost'; rc.treat.mesh.visible = false; rc.treat.carrier = null; }
          scene.remove(rc.root); G.raccoons.splice(i, 1);
          if (treatsLeft() === 0) gameOver();
          continue;
        }
      }
      const dx = tx - rc.x, dz = tz - rc.z, d = Math.hypot(dx, dz) || 1;
      const spd = rc.speed * (rc.treat ? 0.85 : 1);
      rc.x += ((dx / d) * spd + rc.kx) * dt;
      rc.z += ((dz / d) * spd + rc.kz) * dt;
      const damp = Math.exp(-7 * dt);
      rc.kx *= damp; rc.kz *= damp;
      rc.root.position.set(rc.x, 0, rc.z);
      rc.root.rotation.y = Math.atan2(dx, dz);
      const ph = G.time * (8 + spd) + rc.id;
      rc.mesh.position.y = Math.abs(Math.sin(ph)) * 0.15;
      rc.mesh.rotation.z = Math.sin(ph) * 0.12;
      rc.hitT -= dt; rc.orbCd -= dt;
      rc.mesh.material = rc.hitT > 0 ? flashMat : bakedMat;
      const sq = rc.hitT > 0 ? 0.8 : 1;
      rc.mesh.scale.set(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq));
      if (rc.treat) {
        const s = rc.root.scale.x;
        rc.treat.x = rc.x; rc.treat.z = rc.z;
        rc.treat.mesh.position.set(rc.x, 2.25 * s + rc.mesh.position.y * s, rc.z);
      }
    }
  }

  // ---------- treats on the ground: walk over them to bring them home ----------
  function updateTreats(dt, me) {
    for (const t of G.treats) {
      if (t.state !== 'ground' && t.state !== 'lost') t.mesh.visible = true;
      if (t.state === 'ground') {
        t.mesh.position.y = 0.09 + Math.abs(Math.sin(G.time * 5)) * 0.25;
        t.mesh.rotation.y += dt * 3;
        const age = G.time - (t.groundAt ?? G.time);
        t.mesh.visible = age < 4.5 || Math.floor(G.time * 8) % 2 === 0;
        if (age > 6) {
          // nobody picked it up: it hops back to the blanket on its own
          t.state = 'returning'; t.anim = 0; t.from = { x: t.x, z: t.z }; t.mesh.visible = true;
          burst(t.x, 0.6, t.z, '#ffd36e', 6, 3);
          continue;
        }
        if (players(me).some((p) => Math.hypot(t.x - p.x, t.z - p.z) < 1.1)) {
          t.state = 'returning'; t.anim = 0; t.from = { x: t.x, z: t.z };
          G.saves++;
          sfx.save();
          burst(t.x, 0.8, t.z, '#ff9fb2', 10, 4);
          ui.toast('💖 Treat saved!');
        }
      } else if (t.state === 'returning') {
        t.anim += dt * 2.2;
        const k = Math.min(1, t.anim);
        t.x = t.from.x + (t.home.x - t.from.x) * k;
        t.z = t.from.z + (t.home.z - t.from.z) * k;
        t.mesh.position.set(t.x, 0.09 + Math.sin(k * Math.PI) * 3, t.z);
        if (k >= 1) setTreatHome(t);
      }
    }
  }

  // ---------- player weapons ----------
  function fire(me) { return fireFrom(me, G.kind, G.stats, null); }
  function fireFrom(me, kind, stats, by) {
    const w = WEAPON[kind];
    const targets = G.raccoons
      .filter((rc) => rc.state !== 'bonk')
      .map((rc) => ({ rc, d: Math.hypot(rc.x - me.x, rc.z - me.z) }))
      .filter((o) => o.d < stats.range)
      .sort((a, b) => a.d - b.d);
    if (!targets.length) return false;
    if (w.fan) {
      // bunny: one fan aimed at the nearest raccoon; each extra shot adds one more carrot to the fan
      const n = w.fan + 1 + (stats.shots - 1);
      const tg = targets[0].rc, base = Math.atan2(tg.z - me.z, tg.x - me.x);
      const step = Math.min(0.28, 1.3 / (n - 1));
      for (let f = 0; f < n; f++) spawnProj(me, base + (f - (n - 1) / 2) * step, w, stats, by);
    } else {
      for (let k = 0; k < stats.shots; k++) {
        const tg = targets[k % targets.length].rc;
        const base = Math.atan2(tg.z - me.z, tg.x - me.x) + (k >= targets.length ? (k * 0.2) : 0);
        spawnProj(me, base, w, stats, by);
      }
    }
    if (by == null) sfx.shoot();
    return true;
  }

  function spawnProj(me, a, w, stats = G.stats, by = null) {
    const mesh = projGeo[w.proj]();
    mesh.position.set(me.x, 1, me.z);
    mesh.rotation.y = Math.PI / 2 - a;
    if (stats.size > 1) mesh.scale.multiplyScalar(stats.size);
    scene.add(mesh);
    G.projs.push({
      mesh, x: me.x, z: me.z, vx: Math.cos(a) * w.speed, vz: Math.sin(a) * w.speed,
      life: (stats.range / w.speed + 0.15) * (stats.homing ? 1.6 : 1), dmg: stats.dmg,
      pierce: (w.pierce || 0) + (stats.pierce || 0), bounce: (w.bounce || 0) + (stats.bounce || 0),
      homing: stats.homing || 0, splash: stats.splash || 0, size: stats.size || 1,
      hit: new Set(), spin: w.proj !== 'carrot', by,
    });
  }

  function updateProjs(dt) {
    for (let i = G.projs.length - 1; i >= 0; i--) {
      const p = G.projs[i];
      p.life -= dt;
      if (p.homing) {
        // steer toward the nearest raccoon this shot hasn't hit yet
        let best = null, bd = 100;
        for (const rc of G.raccoons) {
          if (rc.state === 'bonk' || p.hit.has(rc.id)) continue;
          const d = (rc.x - p.x) ** 2 + (rc.z - p.z) ** 2;
          if (d < bd) { bd = d; best = rc; }
        }
        if (best) {
          const sp = Math.hypot(p.vx, p.vz) || 1;
          const cur = Math.atan2(p.vz, p.vx), want = Math.atan2(best.z - p.z, best.x - p.x);
          let da = want - cur; da = Math.atan2(Math.sin(da), Math.cos(da));
          const a = cur + Math.max(-1, Math.min(1, da)) * Math.min(Math.abs(da), 8 * dt);
          p.vx = Math.cos(a) * sp; p.vz = Math.sin(a) * sp;
          p.mesh.rotation.y = Math.PI / 2 - a;
        }
        if (Math.random() < dt * 14) burst(p.x, 1, p.z, '#ff8fb8', 1, 0.6, 0.06);
      }
      p.x += p.vx * dt; p.z += p.vz * dt;
      p.mesh.position.set(p.x, 1, p.z);
      if (p.spin) { p.mesh.rotation.x += dt * 12; p.mesh.rotation.z += dt * 9; }
      let dead = p.life <= 0;
      for (const rc of G.raccoons) {
        if (dead || rc.state === 'bonk' || p.hit.has(rc.id)) continue;
        const rr = rc.radius * rc.root.scale.x + 0.3;
        if ((rc.x - p.x) ** 2 + (rc.z - p.z) ** 2 < rr * rr) {
          const sp = Math.hypot(p.vx, p.vz) || 1;
          damage(rc, p.dmg, p.vx / sp, p.vz / sp, p.by);
          p.hit.add(rc.id);
          burst(p.x, 1, p.z, '#ffffff', 3, 2, 0.08);
          if (p.splash) {
            const R = 2.4 * p.size, sd = Math.max(1, Math.ceil(p.dmg * 0.6));
            for (const o of G.raccoons) {
              if (o === rc || o.state === 'bonk') continue;
              const dx = o.x - p.x, dz = o.z - p.z, d = Math.hypot(dx, dz);
              if (d < R) damage(o, sd, dx / (d || 1), dz / (d || 1), p.by);
            }
            burst(p.x, 1, p.z, '#ffb347', 10, 4, 0.12);
          }
          if (p.bounce > 0) {
            p.bounce--;
            const next = G.raccoons.filter((o) => o.state !== 'bonk' && !p.hit.has(o.id))
              .sort((a, b) => ((a.x - p.x) ** 2 + (a.z - p.z) ** 2) - ((b.x - p.x) ** 2 + (b.z - p.z) ** 2))[0];
            if (next) {
              const a = Math.atan2(next.z - p.z, next.x - p.x);
              p.vx = Math.cos(a) * sp; p.vz = Math.sin(a) * sp; p.life = 0.8;
            } else dead = true;
          } else if (p.pierce > 0) { p.pierce--; if (p.homing) p.life = Math.max(p.life, 0.6); }
          else dead = true;
        }
      }
      if (dead) { scene.remove(p.mesh); G.projs.splice(i, 1); }
    }
  }

  // cookies orbiting the player
  function updateOrbit(dt, me) {
    while (G.orbiters.length < G.stats.orbit) {
      const c = new THREE.Group();
      c.add(part('cyl6', '#d9a066', [0, 0, 0], [0.3, 0.08, 0.3]));
      c.add(part('ball0', '#6b3f2a', [0.1, 0.05, 0.05], [0.06, 0.04, 0.06]));
      c.add(part('ball0', '#6b3f2a', [-0.1, 0.05, -0.08], [0.06, 0.04, 0.06]));
      scene.add(c);
      G.orbiters.push(c);
    }
    while (G.orbiters.length > G.stats.orbit) scene.remove(G.orbiters.pop());
    const n = G.orbiters.length;
    G.orbiters.forEach((c, k) => {
      const a = G.time * 3 + (k / n) * Math.PI * 2;
      const x = me.x + Math.cos(a) * 1.8, z = me.z + Math.sin(a) * 1.8;
      c.position.set(x, 0.8, z);
      c.rotation.y += dt * 6;
      for (const rc of G.raccoons) {
        if (rc.state === 'bonk' || rc.orbCd > 0) continue;
        const rr = rc.radius * rc.root.scale.x + 0.35;
        if ((rc.x - x) ** 2 + (rc.z - z) ** 2 < rr * rr) {
          rc.orbCd = 0.45;
          damage(rc, G.stats.dmg, -Math.sin(a), Math.cos(a));
        }
      }
    });
  }

  // ---------- berries (xp) ----------
  function dropBerry(x, z) {
    const mesh = new THREE.Group();
    mesh.add(part('ball1', '#ff5c8a', [0, 0, 0], [0.16, 0.16, 0.16]));
    mesh.add(part('cone4', '#5fbf5a', [0, 0.16, 0], [0.08, 0.08, 0.08]));
    const a = Math.random() * Math.PI * 2, s = 1 + Math.random() * 2;
    mesh.position.set(x, 0.5, z);
    scene.add(mesh);
    G.berries.push({ mesh, x, z, y: 0.5, vx: Math.cos(a) * s, vz: Math.sin(a) * s, vy: 5, pull: false });
  }

  let lastMe = null;
  function updateBerries(dt, me) {
    lastMe = me;
    for (let i = G.berries.length - 1; i >= 0; i--) {
      const b = G.berries[i];
      const d = Math.hypot(me.x - b.x, me.z - b.z);
      if (d < G.stats.magnet) b.pull = true;
      if (b.pull) {
        const sp = 14 * dt;
        b.x += ((me.x - b.x) / (d || 1)) * Math.min(d, sp);
        b.z += ((me.z - b.z) / (d || 1)) * Math.min(d, sp);
        b.y += (0.8 - b.y) * Math.min(1, dt * 8);
      } else {
        b.vy -= 18 * dt;
        b.y += b.vy * dt;
        b.x += b.vx * dt; b.z += b.vz * dt;
        if (b.y < 0.2) { b.y = 0.2; b.vy = 0; b.vx *= 0.8; b.vz *= 0.8; }
      }
      b.mesh.position.set(b.x, b.y + Math.sin(G.time * 4 + i) * 0.05, b.z);
      if (d < 0.6) {
        scene.remove(b.mesh); G.berries.splice(i, 1);
        sfx.berry();
        G.xp++;
        if (G.xp >= G.need) {
          G.xp = 0; G.level++; G.need = Math.round(G.need * 1.35 + 2);
          G.pendingUpgrades++;
          sfx.level();
          burst(me.x, 1.5, me.z, '#ff9fb2', 14, 5);
          offerUpgrade();
        }
      }
    }
  }

  function offerUpgrade() {
    if (ui.upgradesOpen()) return;
    G.legends ||= [];
    // the level this pick belongs to (pending picks are offered oldest first)
    const lvl = G.level - G.pendingUpgrades + 1;
    const legendPool = LEGENDARY.filter((l) => !G.legends.includes(l.id));
    const legendary = lvl % LEGEND_EVERY === 0 && legendPool.length > 0;
    const pool = (legendary ? legendPool : UPGRADES).slice().sort(() => Math.random() - 0.5).slice(0, 3);
    if (legendary) { sfx.level(); ui.banner('🌟 Legendary level!', 1400); }
    ui.showUpgrades(pool, (u) => {
      u.apply(G.stats);
      if (legendary) {
        G.legends.push(u.id);
        ui.toast(`${u.icon} ${u.name} unlocked!`);
        const me = lastMe;
        if (me) burst(me.x, 1.5, me.z, '#ffd36e', 26, 7);
      }
      G.pendingUpgrades--;
      ui.hideUpgrades();
      if (G.pendingUpgrades > 0) setTimeout(offerUpgrade, 150);
    }, { legendary });
  }

  // ---------- AI defenders (bots) ----------
  const BOT_NAMES = ['Mochi', 'Tofu', 'Boba', 'Dango', 'Kimchi', 'Yuzu', 'Nori', 'Bori'];
  const BOT_KINDS = ['cat', 'dog', 'frog', 'bunny'];
  const BOT_ACCENTS = ['#ff8fab', '#7cc6fe', '#ffd36e', '#9be3a0'];
  const STRATS = ['guard', 'hunter', 'rescuer'];
  const STRAT_ICON = { guard: '🛡️', hunter: '🏹', rescuer: '💖' };
  G.setBots = (n) => {
    n = Math.max(0, Math.min(12, n | 0));
    while (G.bots.length < n) {
      const k = G.bots.length, strategy = STRATS[k % 3];
      G.bots.push({
        id: `bot-${k}`, kind: BOT_KINDS[k % 4], accent: BOT_ACCENTS[k % 4], strategy,
        name: `${STRAT_ICON[strategy]}${BOT_NAMES[k % 8]}`,
        x: Math.cos(k * 2.1) * 3, z: Math.sin(k * 2.1) * 3 + 2, face: 0, fireT: Math.random(),
        stats: { ...BASE, fireCd: BASE.fireCd * 1.15, speed: 5 },
      });
    }
    G.bots.length = n;
  };

  function nearest(list, b) {
    let best = null, bd = Infinity;
    for (const o of list) { const d = (o.x - b.x) ** 2 + (o.z - b.z) ** 2; if (d < bd) { bd = d; best = o; } }
    return best;
  }

  function updateBots(dt) {
    if (G.mode === 'client' || G.phase === 'idle' || G.phase === 'over') return;
    const alive = G.raccoons.filter((r) => r.state !== 'bonk');
    const thieves = alive.filter((r) => r.treat);
    G.bots.forEach((b, i) => {
      let tx, tz;
      const patrol = G.time * 0.5 + i * 2.1;
      if (b.strategy === 'rescuer') {
        // bring dropped treats home first, then chase whoever is carrying one
        const t = nearest(G.treats.filter((t) => t.state === 'ground'), b);
        const c = t ? null : nearest(thieves, b);
        if (t) { tx = t.x; tz = t.z; } else if (c) { tx = c.x; tz = c.z; }
      } else if (b.strategy === 'hunter') {
        // chase thieves (then anyone), but keep shooting distance
        const c = nearest(thieves, b) || nearest(alive, b);
        if (c) {
          const d = Math.hypot(c.x - b.x, c.z - b.z) || 1, keep = 3.5;
          tx = c.x - ((c.x - b.x) / d) * keep; tz = c.z - ((c.z - b.z) / d) * keep;
        }
      } else {
        // guard: stay near the blanket, step toward raccoons that get close
        const c = nearest(alive.filter((r) => Math.hypot(r.x, r.z) < 10), b);
        if (c) { tx = c.x * 0.55; tz = c.z * 0.55; }
      }
      if (tx === undefined) { tx = Math.cos(patrol) * 5; tz = Math.sin(patrol) * 5; }
      const dx = tx - b.x, dz = tz - b.z, d = Math.hypot(dx, dz);
      if (d > 0.3) {
        const step = Math.min(d, b.stats.speed * dt);
        b.x += (dx / d) * step; b.z += (dz / d) * step;
        b.face = Math.atan2(dx, dz);
      }
      const r = Math.hypot(b.x, b.z);
      if (r > ISLAND_R - 1) { b.x *= (ISLAND_R - 1) / r; b.z *= (ISLAND_R - 1) / r; }
      b.fireT -= dt;
      if (b.fireT <= 0) b.fireT = fireFrom(b, b.kind, b.stats, b.id) ? b.stats.fireCd * (WEAPON[b.kind].cdMul || 1) : 0.15;
    });
  }

  // ---------- main update ----------
  G.update = (dt, me) => {
    G.time += dt;
    const sim = G.mode !== 'client';
    if (sim && G.phase === 'break' && G.time >= G.phaseEnd) {
      G.startWave(G.wave + 1, (Math.random() * 1e9) | 0, G.players());
    }
    if (sim && G.phase === 'over' && G.mode === 'leader' && G.time > G.overAt + 9) G.reset();
    if (sim && G.phase === 'wave') {
      const t = G.time - G.waveStart;
      while (G.queue.length && G.queue[0].delay <= t) spawn(G.queue.shift());
      if (!G.queue.length && G.raccoons.length === 0) endWave();
    }
    if (!G.noPlayer && G.phase !== 'idle' && G.phase !== 'over') {
      G.fireT -= dt;
      if (G.fireT <= 0) {
        const cd = G.stats.fireCd * (WEAPON[G.kind].cdMul || 1);
        G.fireT = fire(me) ? cd : 0.1;
      }
      updateOrbit(dt, me);
    }
    updateBots(dt);
    updateRaccoons(dt);
    updateProjs(dt);
    if (sim) updateTreats(dt, me); else clientTreats(dt);
    if (!G.noPlayer) updateBerries(dt, me);
  };

  // ---------- multiplayer glue ----------
  G.snapshot = () => ({
    ph: G.phase, w: G.wave, pe: q2(Math.max(0, G.phaseEnd - G.time)),
    r: G.raccoons.map((rc) => [rc.id, VCODE.indexOf(rc.variant), q2(rc.x), q2(rc.z), rc.state === 'bonk' ? 2 : rc.treat ? 1 : 0, rc.hp]),
    t: G.treats.map((t) => [TS.indexOf(t.state), q2(t.x), q2(t.z), t.carrier ? t.carrier.id : 0]),
  });

  function phaseChanged(old, ph, w) {
    if (ph === 'wave' && (old !== 'wave' || w !== G.wave)) {
      sfx.wave();
      ui.banner(w % 5 === 0 ? `Wave ${w} — BOSS RACCOON! 👑` : `Wave ${w} — raccoons incoming! 🦝`, 2200);
    } else if (ph === 'break' && old === 'wave') ui.banner(`Wave ${G.wave} cleared! 🌸 Short break…`, 2500);
    else if (ph === 'over' && old !== 'over') ui.gameOver(w, G.kills);
    if (old === 'over' && ph !== 'over') resetLocal();
  }

  function bonkVisual(rc) {
    rc.state = 'bonk';
    rc.vy = 7;
    const d = Math.hypot(rc.x, rc.z) || 1;
    rc.kx = (rc.x / d) * 4; rc.kz = (rc.z / d) * 4;
    if (rc.myHit) G.kills++;
    sfx.bonk();
    burst(rc.x, 1.2, rc.z, '#ffd36e', 10, 5);
    burst(rc.x, 1.2, rc.z, '#ffffff', 5, 3);
    for (let i = 0; i < rc.berries; i++) dropBerry(rc.x, rc.z);
    rc.treat = null;
  }

  G.applySnapshot = (s) => {
    if (G.mode !== 'client' || !s) return;
    if (s.ph !== G.phase || s.w !== G.wave) phaseChanged(G.phase, s.ph, s.w);
    G.phase = s.ph; G.wave = s.w; G.phaseEnd = G.time + s.pe;
    const byId = new Map(G.raccoons.map((rc) => [rc.id, rc]));
    const seen = new Set();
    for (const [id, v, x, z, st, hp] of s.r) {
      seen.add(id);
      let rc = byId.get(id);
      if (!rc) {
        if (st === 2) continue;
        rc = createRaccoon(id, VCODE[v], x, z, hp);
        byId.set(id, rc);
      }
      if (rc.state === 'bonk') continue;
      rc.tx = x; rc.tz = z; rc.hp = hp;
      if (st === 2) bonkVisual(rc); else rc.state = st ? 'out' : 'in';
      rc.treat = null;
    }
    for (let i = G.raccoons.length - 1; i >= 0; i--) {
      const rc = G.raccoons[i];
      if (!seen.has(rc.id) && rc.state !== 'bonk') { scene.remove(rc.root); G.raccoons.splice(i, 1); }
    }
    s.t.forEach(([st, x, z, cid], i) => {
      const t = G.treats[i];
      const ns = TS[st];
      if (ns === 'lost' && t.state !== 'lost' && t.state !== 'home') ui.toast('🦝 A treat was carried away!');
      t.state = ns; t.x = x; t.z = z; t.carrier = null;
      t.mesh.visible = ns !== 'lost';
      if (ns === 'carried') {
        const rc = byId.get(cid);
        if (rc && rc.state !== 'bonk') { rc.treat = t; t.carrier = rc; }
      } else if (ns === 'home') {
        t.mesh.position.set(t.home.x, 0.09, t.home.z);
        t.mesh.rotation.set(0, 0, 0);
      }
    });
    for (const id of Object.keys(G.myHits)) if (!seen.has(+id)) delete G.myHits[id];
  };

  function clientTreats(dt) {
    for (const t of G.treats) {
      if (t.state === 'ground') {
        t.mesh.position.set(t.x, 0.09 + Math.abs(Math.sin(G.time * 5)) * 0.25, t.z);
        t.mesh.rotation.y += dt * 3;
      } else if (t.state === 'returning') {
        const p = t.mesh.position;
        p.x += (t.x - p.x) * Math.min(1, dt * 8);
        p.z += (t.z - p.z) * Math.min(1, dt * 8);
        p.y = 1.5;
      }
    }
  }

  // leader: apply another player's cumulative damage report
  G.applyRemoteHits = (pid, totals) => {
    if (G.mode === 'client' || !totals) return;
    const applied = G.applied[pid] || (G.applied[pid] = {});
    const o = G.others.get(pid);
    for (const id of Object.keys(totals)) {
      const d = totals[id] - (applied[id] || 0);
      if (d <= 0) continue;
      applied[id] = totals[id];
      const rc = G.raccoons.find((r) => r.id === +id);
      if (!rc) continue;
      let dx = 0, dz = 1;
      if (o) { const l = Math.hypot(rc.x - o.x, rc.z - o.z) || 1; dx = (rc.x - o.x) / l; dz = (rc.z - o.z) / l; }
      damage(rc, d, dx, dz, pid);
    }
  };

  // a client became the leader: turn rendered raccoons into simulated ones
  G.becomeLeader = () => {
    G.mode = 'leader';
    G.queue = [];
    G.nextId = Math.max(G.nextId, ...G.raccoons.map((rc) => rc.id + 1));
    for (const rc of G.raccoons) {
      rc.x = rc.tx; rc.z = rc.tz; rc.target = null;
      if (rc.state === 'out') rc.exit = exitPoint(rc.x, rc.z);
      rc.maxHp = rc.maxHp || rc.hp;
    }
    for (const t of G.treats) {
      if (t.state === 'returning') setTreatHome(t);
      if (t.state === 'carried' && !t.carrier) { t.state = 'ground'; }
      if (t.state === 'ground') t.groundAt = G.time;
    }
    if (G.phase === 'over') G.overAt = G.time;
  };

  return G;
}
