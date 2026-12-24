# CYCLE HANDOFF — SANDLINE: BLACK DUST (Cycles 1–7 Complete)

`npx tsc --noEmit`, `npm test` (7/7), `npm run build`, and full Playwright suite PASS.
See `SHIP_HANDOFF.md` for deployment + controls.

## Frozen Contracts
- `src/render/contracts.ts` (Camera/FoW/Architecture/Cutaway)
- `src/render/textures/types.ts`, `units/types.ts`, `props/types.ts`, `lighting/types.ts`, `gore/types.ts`, `ui/polishContracts.ts`
- `src/sim/types.ts`: Cycle-6 fields `ac130Orbit`, `airstrikes`, `isrDrone`, `mortarShells`, `ewJammers`, `chemlights`, `hostages`; commands `CALL_AC130_ORBIT`, `AC130_FIRE`, `CALL_AIRSTRIKE`, `CALL_ISR_DRONE`, `ZIPTIE_HVT` (hashed in `prng.ts`).

## Shipped Modules
- **C1:** `render/camera.ts`, `fogOfWar.ts`, `architecture.ts`, `cutaway.ts`.
- **C2:** `render/textures/{index,masonryPbr,groundPbr,propPbr}.ts`, `render/environment/{streetGrounding,alleyClutter}.ts`.
- **C3:** `render/units/{operatorRig,insurgentRig,weaponsMesh,animator}.ts`.
- **C4:** `render/props/{bazaarAndInterior,rooftopAndInteractables,vehicles,destructionSwapper,interactPrompts}.ts`.
- **C5:** `render/lighting/{postPipeline,nvgSystem,volumetrics,dynamicLights}.ts` (N8AO + P43/P45/FLIR).
- **C6:** `sim/airSupport.ts`, `render/gore/{arterialSpray,bloodDecals,gibsAndTrails,index}.ts`, `audio/occludedFoley.ts`.
- **C7:** `render/environment/mapVignettes.ts`, `ui/portraitPreview.ts`, `ui/tacticalHudPolish.ts`, `render/perfAudit.ts`, `render/batchOptimizer.ts`.
- **Lead wiring:** `render/scene.ts`, `main.ts`, `ui/hud.ts`, `ui/barracksUI.ts`, `styles.css`.

## QA
- `qa-artifacts/cycle-01-*`…`cycle-06-*`, `final-01-barracks-3d.png`…`final-06-ac130-flir-gore.png`.
- `tests/cycle1..7*.spec.ts`, `tests/cycle6-sim.test.ts`, `tests/cycle7-sim.test.ts`, legacy `tests/e2e.spec.ts`, `tests/sim-and-server.test.ts`.
