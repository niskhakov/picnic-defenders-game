// Game tuning: weapons, raccoon types, upgrades, wave scaling.

export function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Wave size scales with the number of people playing right now: every player gets roughly the
// same load (~3 + 2/wave raccoons), so one player can carry a wave alone and a crowd gets a horde.
export function waveSize(wave, players) {
  const p = Math.max(1, players || 1);
  return Math.min(140, Math.round(2 + p * (3 + wave * 2)));
}

export const BASE = { fireCd: 0.75, shots: 1, dmg: 1, range: 9, speed: 6, magnet: 2.4, orbit: 0, homing: 0, splash: 0, bounce: 0, pierce: 0, size: 1 };
export const WEAPON = {
  cat:   { proj: 'yarn',   speed: 17, cdMul: 0.7 },
  dog:   { proj: 'ball',   speed: 14, bounce: 1 },
  frog:  { proj: 'bubble', speed: 11, pierce: 3, cdMul: 1.05 },
  bunny: { proj: 'carrot', speed: 14, fan: 2, cdMul: 1.5 },
};
export const RACCOON = {
  cub:    { hp: 3,  speed: 3.0, radius: 0.55, berries: 1 },
  quick:  { hp: 2,  speed: 4.6, radius: 0.5,  berries: 1 },
  chubby: { hp: 9,  speed: 2.0, radius: 0.75, berries: 3 },
  boss:   { hp: 40, speed: 1.5, radius: 1.5,  berries: 14 },
};
export const PATHS = [0, 1, 2, 3].map((k) => (k / 4) * Math.PI * 2 + Math.PI / 4);

export const UPGRADES = [
  { id: 'shots', icon: '✨', name: '+1 shot', apply: (s) => { s.shots += 1; } },
  { id: 'rate', icon: '⚡', name: 'Faster', apply: (s) => { s.fireCd *= 0.8; } },
  { id: 'dmg', icon: '💪', name: 'Stronger', apply: (s) => { s.dmg += 1; } },
  { id: 'speed', icon: '🐾', name: 'Zoomies', apply: (s) => { s.speed *= 1.12; } },
  { id: 'magnet', icon: '🧲', name: 'Berry magnet', apply: (s) => { s.magnet += 1.6; } },
  { id: 'orbit', icon: '🍪', name: 'Cookie orbit', apply: (s) => { s.orbit += 1; } },
  { id: 'range', icon: '🎯', name: 'Long range', apply: (s) => { s.range += 2; } },
];

// Every LEGEND_EVERY levels you pick 1 of 3 legendary abilities instead (each only once).
export const LEGEND_EVERY = 5;
export const LEGENDARY = [
  { id: 'homing', icon: '💘', name: 'Heart-seekers', desc: 'Shots home in on raccoons', apply: (s) => { s.homing = 1; } },
  { id: 'splash', icon: '💥', name: 'Picnic Boom', desc: 'Hits pop and bonk nearby raccoons', apply: (s) => { s.splash = 1; } },
  { id: 'ricochet', icon: '🔁', name: 'Ricochet', desc: 'Every shot bounces 2 more times', apply: (s) => { s.bounce += 2; } },
  { id: 'giant', icon: '🌟', name: 'Mega Snacks', desc: 'Huge shots, +2 damage, pierce 1', apply: (s) => { s.size = 1.8; s.dmg += 2; s.pierce += 1; } },
];
