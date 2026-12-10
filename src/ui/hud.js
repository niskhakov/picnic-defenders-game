// DOM overlay: banners, toasts, upgrade cards, game over, HUD.
export const $ = (id) => document.getElementById(id);

const EMOJI = { cat: '🐱', dog: '🐶', frog: '🐸', bunny: '🐰' };
const TREATS = ['🍓', '🧁', '🍙', '🍩', '🥪', '🍪', '🍉', '🥧', '🍡', '🧃', '🍰', '🍎'];
const UPGRADE_DESC = {
  shots: 'Throw one more at a time',
  rate: 'Attack 20% more often',
  dmg: 'Every hit bonks harder',
  speed: 'Run around 12% faster',
  magnet: 'Pull berries from farther',
  orbit: 'A cookie circles you',
  range: 'Reach raccoons farther away',
};

let bannerTimer = 0, bannerOutTimer = 0;
export const ui = {
  banner(text, ms = 2000) {
    const b = $('banner');
    b.textContent = text;
    b.classList.remove('hidden', 'out');
    b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
    clearTimeout(bannerTimer); clearTimeout(bannerOutTimer);
    bannerTimer = setTimeout(() => {
      b.classList.add('out');
      bannerOutTimer = setTimeout(() => b.classList.add('hidden'), 260);
    }, ms);
  },
  toast(text) {
    const box = $('toasts');
    if (!box) return ui.banner(text, 1100);
    while (box.children.length >= 3) box.firstChild.remove();
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = text;
    box.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, 1300);
    if (text.includes('snatched')) {
      const p = $('hud-picnic');
      p.classList.remove('hit'); void p.offsetWidth; p.classList.add('hit');
    }
  },
  upgradesOpen: () => !$('upgrades').classList.contains('hidden'),
  showUpgrades(pool, pick, { legendary = false } = {}) {
    const el = $('upgrades');
    el.classList.toggle('legendary', legendary);
    el.innerHTML = `<div class="title">${legendary ? '🌟 Legendary! Pick one' : 'Level up! Pick one ✨'}</div><div class="cards"></div>`;
    const cards = el.querySelector('.cards');
    for (const u of pool) {
      const b = document.createElement('button');
      b.innerHTML = `<span class="ico">${u.icon}</span><span class="nm"></span><span class="ds"></span>`;
      b.querySelector('.nm').textContent = u.name;
      b.querySelector('.ds').textContent = u.desc || UPGRADE_DESC[u.id] || '';
      b.addEventListener('pointerdown', (e) => { e.stopPropagation(); pick(u); });
      cards.appendChild(b);
    }
    el.classList.remove('hidden');
  },
  hideUpgrades() { $('upgrades').classList.add('hidden'); },
  gameOver(wave, kills) {
    const name = window.playerProfile?.name;
    $('over-text').textContent = `The raccoons took the whole picnic${name ? `, ${name}` : ''}! Brush off the crumbs and try again.`;
    $('over-wave').textContent = wave;
    $('over-kills').textContent = kills;
    $('over').classList.remove('hidden');
  },
};

let hudT = 0, builtTreats = false, lastLeft = -1;
function buildTreats() {
  const el = $('hud-picnic');
  el.innerHTML = TREATS.map((t) => `<i>${t}</i>`).join('');
  builtTreats = true;
}

export function updateHud(game, dt) {
  hudT -= dt;
  if (hudT > 0) return;
  hudT = 0.15;
  if (!builtTreats) buildTreats();
  const left = game.treatsLeft();
  if (left !== lastLeft) {
    lastLeft = left;
    const icons = $('hud-picnic').children;
    for (let i = 0; i < icons.length; i++) icons[i].classList.toggle('gone', i >= left);
  }
  const wave = $('hud-wave');
  const counting = game.phase === 'break' && game.wave > 0;
  wave.textContent = counting
    ? `🌸 Next wave in ${Math.max(0, Math.ceil(game.phaseEnd - game.time))}`
    : `🌙 Wave ${Math.max(1, game.wave)}`;
  wave.classList.toggle('countdown', counting);
  $('hud-online').textContent = `👥 ${game.players()}`;
  $('hud-kills').textContent = `🦝 ${game.kills}`;
  $('xpfill').style.width = `${Math.min(100, (game.xp / game.need) * 100)}%`;
  $('lvl').textContent = `Lv ${game.level}`;
  const prof = window.playerProfile;
  if (prof) {
    $('hud-name').textContent = prof.name;
    $('hud-avatar').textContent = EMOJI[prof.kind] || EMOJI[game.kind] || '🐾';
  }
}
