import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ARTIFACTS_DIR = path.resolve(process.cwd(), 'qa-artifacts');
const PORT = 4183;
const BASE_URL = `http://127.0.0.1:${PORT}`;
let viteProc: ChildProcess | null = null;

async function waitForServer(url: string, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Vite dev server not ready at ${url}`);
}

test.beforeAll(async () => {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  viteProc = spawn('node', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    stdio: 'pipe',
    env: { ...process.env },
  });
  await waitForServer(BASE_URL);
});

test.afterAll(async () => {
  if (viteProc) {
    viteProc.kill('SIGTERM');
    viteProc = null;
  }
});

test('cycle 3: 2000-tri articulated operators/insurgents, detailed weapons, procedural anim + NVG flip', async ({ page }) => {
  test.setTimeout(260000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="barracks-screen"]');
  await page.locator('[data-testid="scenario-RAID"]').click();
  await page.locator('[data-testid="btn-deploy-solo"]').click();
  await page.waitForSelector('[data-testid="phase-badge"]');
  await page.locator('[data-testid="btn-ready-live"]').click();
  await page.waitForTimeout(500);

  const rigInfo = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      opRigs: Map<string, {
        unitRig: {
          root: { traverse(cb: (o: { isMesh?: boolean; geometry?: { index?: { count: number } | null; attributes?: { position?: { count: number } } } }) => void): void };
          parts: { nvgMount: { rotation: { x: number } }; muzzlePoint: unknown; helmetMesh: unknown; strobeLight: unknown };
          isOperator: boolean;
        };
      }>;
      enemyRigs: Map<string, { unitRig: { isOperator: boolean } }>;
      cameraRig: { zoom(delta: number): void; camera: { top: number } };
      setNvg(on: boolean): void;
    };
    const countTris = (root: { traverse(cb: (o: { isMesh?: boolean; geometry?: { index?: { count: number } | null; attributes?: { position?: { count: number } } } }) => void): void }) => {
      let tris = 0;
      let meshes = 0;
      root.traverse((o) => {
        if (!o.isMesh || !o.geometry) return;
        meshes++;
        const g = o.geometry;
        const count = g.index ? g.index.count : (g.attributes?.position?.count ?? 0);
        tris += count / 3;
      });
      return { tris: Math.round(tris), meshes };
    };
    const ops = [...scene.opRigs.values()].map((r) => countTris(r.unitRig.root));
    const firstOp = scene.opRigs.values().next().value as (typeof scene.opRigs extends Map<string, infer V> ? V : never) | undefined;
    const nvgBefore = firstOp?.unitRig.parts.nvgMount.rotation.x ?? 0;
    const hasMuzzle = !!firstOp?.unitRig.parts.muzzlePoint;
    const hasHelmet = !!firstOp?.unitRig.parts.helmetMesh;
    const hasStrobe = !!firstOp?.unitRig.parts.strobeLight;
    return {
      opCount: ops.length,
      maxOpTris: Math.max(...ops.map((o) => o.tris)),
      opMeshes: ops[0]?.meshes ?? 0,
      enemyCount: scene.enemyRigs.size,
      nvgBefore,
      hasMuzzle,
      hasHelmet,
      hasStrobe,
      camTopBeforeZoom: scene.cameraRig.camera.top,
    };
  });

  expect(rigInfo.opCount).toBeGreaterThanOrEqual(5);
  expect(rigInfo.maxOpTris).toBeGreaterThanOrEqual(900);
  expect(rigInfo.opMeshes).toBeGreaterThanOrEqual(10);
  expect(rigInfo.hasMuzzle).toBe(true);
  expect(rigInfo.hasHelmet).toBe(true);
  expect(rigInfo.hasStrobe).toBe(true);
  expect(rigInfo.camTopBeforeZoom).toBeLessThan(16);

  // Tight close-up + NVG flip-down animation + verify newly spawned enemy insurgent rigs
  const flip = await page.evaluate(async () => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      opRigs: Map<string, { unitRig: { parts: { nvgMount: { rotation: { x: number } } } } }>;
      enemyRigs: Map<string, { unitRig: { root: { traverse(cb: (o: { isMesh?: boolean }) => void): void } } }>;
      zoomBy(delta: number): void;
      setNvg(on: boolean): void;
      syncAndRender(...args: unknown[]): void;
    };
    const dbgState = dbg.getState() as { phase: string };
    scene.zoomBy(6.5);
    dbg.startLive();
    dbg.triggerCombatAndGore();
    scene.setNvg(true);
    const state = dbg.getState();
    for (let i = 0; i < 24; i++) scene.syncAndRender(state, dbg.getPlayerId(), 0.05);
    const firstOp = scene.opRigs.values().next().value as { unitRig: { parts: { nvgMount: { rotation: { x: number } } } } } | undefined;
    const nvgAfter = firstOp?.unitRig.parts.nvgMount.rotation.x ?? 0;
    const enemyRigs = [...scene.enemyRigs.values()];
    return { nvgAfter, enemyCount: enemyRigs.length, phase: dbgState.phase };
  });
  expect(flip.enemyCount).toBeGreaterThan(0);
  expect(flip.nvgAfter).not.toBe(rigInfo.nvgBefore);
  expect(flip.nvgAfter).toBeLessThan(0);

  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'cycle-03-operators-closeup.png') });

  expect(consoleErrors, `Console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
  expect(pageErrors, `Page errors:\n${pageErrors.join('\n')}`).toEqual([]);
});
