# SANDLINE: BLACK DUST — Handoff

## Run Commands
- **Dev:** `npm run dev` (Vite `:5173`, proxies `/api` & `/ws` -> `:8787`)
- **Build & Typecheck:** `npx tsc --noEmit && bun run build`
- **Server (Bun + SQLite):** `PORT=8787 SANDLINE_DB=sandline.sqlite bun run server/index.ts`
- **Sim & Server Tests:** `npm run test` (`node --test tests/sim-and-server.test.ts`; Bun-compatible)
- **Playwright E2E (SwiftShader):** `npm run test:e2e`

## Tencent Lighthouse VPS Deploy (2 vCPU / 2 GB RAM)
```bash
bun install --production && bun run build
PORT=8787 SANDLINE_DB=/var/lib/sandline/sandline.sqlite bun run server/index.ts
```
Serve `dist/` via Nginx/Caddy and proxy `/api` + `/ws` to `127.0.0.1:8787` (< 100 MB RAM idle; native `Bun.serve` + `bun:sqlite` with Node fallback).

## Exported Contracts
- **`src/sim/types.ts`:** `SimState`, `SimCommand` (18 commands incl. `MOVE_SQUAD`, `BREACH_FLASH`, `PLACE_WALL_C4`, `INTERACT_ENV`, `CALL_CAS_STRAFE`, `CALL_FLARE_OR_SMOKE`, `AMMO_CHECK`), `GoreEvent`, `AudioEvent`, `BarracksState`, `OpforMemory`, `MatchCommitPayload`.
- **`src/sim/engine.ts` / `prng.ts`:** `createSimState`, `stepSim`, `computeStateHash`, `applyDamageToOperator`, `applyDamageToEnemy`, `damageWallTile`, `damageEnvHazard`, `triggerBreakerSector`, `shootLightFixture`, `spawnDefendTechnical`, `triggerWeaponJam`, `setPlayerAiTakeover`. Pure TS (zero `three`/DOM/`Math.random`).
- **`server/index.ts`:** `startServer({ port, dbPath })`; REST `/api/health`, `/api/barracks/:playerId`, `/api/barracks/:playerId/recruit`, `/api/match/commit` (dual-hash verified `5×2` co-op, `409` on mismatch); WS `/ws` lockstep relay.

## QA Summary
- `npx tsc --noEmit` & `bun run build`: **PASS**
- `tests/sim-and-server.test.ts`: **5/5 PASS** (500-tick determinism, gore/KIA/drag, Addendum #1 & #2 mechanics, `5×2` WS + SQLite persistence)
- `tests/e2e.spec.ts`: **1/1 PASS** (0 console errors, 0 page errors, 6 verified screenshots in `qa-artifacts/`)
