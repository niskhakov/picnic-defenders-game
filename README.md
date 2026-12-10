# Picnic Defenders 🧺🦝

**▶ Play: https://picnic-defenders.vercel.app** · Projector view: https://picnic-defenders.vercel.app/?screen

A cozy low-poly co-op mobile game built in 90 minutes for **Supabase Builder Day — Seoul**.

Cute forest animals defend the village picnic from waves of raccoon thieves.
The whole room plays together from their phones, and **every wave grows with the number of people online**.

## How to play
- Pick an animal, a name and a scarf color, then tap **Play**.
- Drag anywhere on the screen to walk (WASD / arrows on desktop). Attacks fire automatically:
  - 🐱 Cat: fast yarn balls
  - 🐶 Dog: tennis balls that bounce to the next raccoon
  - 🐸 Frog: bubbles that pierce through
  - 🐰 Bunny: carrot fans
- Raccoons grab treats off the blanket and run for the forest. Bonk the thief and it drops the treat;
  walk over the treat to send it home 💖.
- Bonked raccoons drop berries 🍓. Collect them to level up and pick 1 of 3 upgrades.
- Every 5th wave a crowned **Boss Raccoon** shows up, with HP that scales with the crowd.
- Lose all 12 treats and the raccoons win. The run is saved and a new round starts.

## How Supabase is used
- **Realtime Presence**: who is online. Drives the wave size and elects a leader
  (the projector screen if open, otherwise the earliest player).
- **Realtime Broadcast**: the leader simulates raccoons, treats and waves and broadcasts compact snapshots.
  Phones send their position plus *cumulative* damage per raccoon, so a lost message never loses a hit.
  Inputs go leader-only over REST, so they don't fan out to every client.
- **Postgres + RLS**: runs and top defenders are saved at game over (`supabase/migrations`).

Wave size: `4 + 2·wave + players·(2 + 1.2·wave)`.

## Stack
- Vite + Three.js. All low-poly models (animals, raccoons, village) are generated in code; no external assets.
- Supabase Realtime + Postgres, deployed on Vercel.

## Run locally
```sh
npm install
cp .env.example .env   # Supabase URL + publishable key (without them: offline solo mode)
npm run dev            # http://localhost:5173, also reachable from phones on your LAN
```

## Layout
```
src/main.js        bootstrap: renderer, camera, player, remote players, net glue, projector view
src/scene/         low-poly models (baked into one mesh for crowds), world, particles + sfx
src/game/          core loop (waves, raccoons, weapons, treats, berries) + tuning config
src/ui/            input, HUD, start screen
src/net.js         Supabase Realtime layer (presence, leader election, snapshots, runs)
supabase/          migrations (schema + RLS)
```
