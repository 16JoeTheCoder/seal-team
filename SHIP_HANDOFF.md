# SANDLINE: BLACK DUST — SHIP HANDOFF

## Shipped (7 Cycles)
- **C1:** tight iso camera + follow-cam/snap, Kickers FoW shroud, merged walls/roofs, cutaway.
- **C2:** 1024² procedural PBR registry, curbs/drains/skid decals, instanced poles/cables/clutter.
- **C3:** articulated SEAL/insurgent rigs, detailed weapons, procedural animator, GPNVG flip.
- **C4:** bazaar props, Technical/sedan/Black Hawk, EW jammer, destruction swapper (500 debris + rebar), prompts.
- **C5:** 4096 shadows, N8AO pipeline, P43/P45 NVG + FLIR, volumetrics, dynamic lights.
- **C6:** AC-130 25/40/105mm, A-10/JDAM, MQ-9 ISR, mortars, S-Vest, EW blocking, chemlights, hostages/HVT; 3,500 decals + 500 gibs + bootprints/drag smears; occluded foley.
- **C7:** 3-map vignettes, live 3D portrait, HUD polish (compass/fire support/EW/optics/follow), perf audit + draw-call batching (<300).

## Verified
- `npx tsc --noEmit` · `npm test` 7/7 · `npm run build` · `npx playwright test` 8/8.
- 0 console/page errors; drawCalls <300; reload geometry leak ≤10.
- Artifacts: `qa-artifacts/cycle-01-*`…`cycle-06-*`, `final-01-barracks-3d.png`…`final-06-ac130-flir-gore.png`.

## Controls
`WASD/Arrows` pan · `MMB` pan · `Wheel` zoom · `Space` READY/snap · `1–5` select · `N` optics OFF→P43→P45→FLIR · `Q` breach · `U` C4 · `X` Little Bird · `Z` A-10/JDAM · `Y` AC-130/caliber · `I` ISR · `F` interact/zip-tie · `R R` ammo.

## Tencent Lighthouse Deploy (2 vCPU / 2 GB, Bun + SQLite)
```bash
mkdir -p /var/lib/sandline
bun install --production && bun run build
PORT=8787 SANDLINE_DB=/var/lib/sandline/sandline.sqlite bun run server/index.ts
```
Serve `dist/` via Nginx/Caddy, proxy `/api` + `/ws` to `127.0.0.1:8787`. Idle RAM <100 MB.
Systemd `ExecStart=/usr/local/bin/bun run /opt/sandline/server/index.ts`, `Environment=PORT=8787 SANDLINE_DB=/var/lib/sandline/sandline.sqlite`, `Restart=always`.
