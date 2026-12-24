import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ARTIFACTS_DIR = path.resolve(process.cwd(), 'qa-artifacts');
const PORT = 4184;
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

test('cycle 4: hero bazaar props, Technical vehicle, EW jammer, breached rebar wall & car-bomb wreck', async ({ page }) => {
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

  const raidInfo = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      coverMeshes: Map<string, { children: unknown[]; traverse(cb: (o: { isMesh?: boolean }) => void): void }>;
      destruction: { group: { children: unknown[] }; getDebrisInstanceCount(): number };
      prompts: { getActivePrompt(): string | null };
      hazardMeshes: Map<string, { children: unknown[] }>;
      mapGroup: { traverse(cb: (o: { name?: string; isMesh?: boolean; castShadow?: boolean }) => void): void };
      cameraRig: { focusOn(x: number, z: number, instant?: boolean): void };
    };
    const coverStats = [...scene.coverMeshes.values()].map((g) => {
      let meshes = 0;
      g.traverse((o) => {
        if (o.isMesh) meshes++;
      });
      return meshes;
    });
    const breach = dbg.breachMudBrickWall() as { tx: number; tz: number; collapsed: boolean } | null;
    const wreck = dbg.detonateHazard('PARKED_CAR') as { state: string; firePools: number } | null;
    // advance a few render frames so destruction visuals update
    const st = dbg.getState();
    for (let i = 0; i < 10; i++) scene.cameraRig.focusOn((st as { operators: { x: number; z: number }[] }).operators[0].x, (st as { operators: { x: number; z: number }[] }).operators[0].z, true);
    return {
      coverCount: coverStats.length,
      maxCoverMeshes: Math.max(...coverStats),
      breach,
      wreck,
      destructionChildren: scene.destruction.group.children.length,
      debris: scene.destruction.getDebrisInstanceCount(),
    };
  });

  expect(raidInfo.coverCount).toBeGreaterThan(3);
  expect(raidInfo.maxCoverMeshes).toBeGreaterThanOrEqual(2);
  expect(raidInfo.breach?.collapsed).toBe(true);
  expect(raidInfo.wreck?.state).toBe('DETONATED');
  expect(raidInfo.destructionChildren).toBeGreaterThan(0);

  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'cycle-04-props-destruction.png') });

  // Annex 13: Technical + EW Jammer + shutter/breaker/DShK factory props
  await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    dbg.deployScenario('DEFEND');
    dbg.startLive();
    dbg.spawnTechnical();
    dbg.stepTicks(6);
  });
  await page.waitForTimeout(400);

  const defendInfo = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      decorativeJammer: { children: unknown[] } | null;
      technicalMeshes: Map<string, { children: unknown[]; traverse(cb: (o: { name?: string; isMesh?: boolean }) => void): void }>;
      interactableMeshes: Map<string, { children: unknown[] }>;
      prompts: { getActivePrompt(): string | null };
    };
    const techs = [...scene.technicalMeshes.values()];
    let turretFound = false;
    let techMeshes = 0;
    for (const t of techs) {
      t.traverse((o) => {
        if (o.isMesh) techMeshes++;
        if (o.name === 'turret') turretFound = true;
      });
    }
    return {
      techCount: techs.length,
      turretFound,
      techMeshes,
      jammerChildren: scene.decorativeJammer?.children.length ?? 0,
      interactableCount: scene.interactableMeshes.size,
    };
  });
  expect(defendInfo.techCount).toBeGreaterThanOrEqual(1);
  expect(defendInfo.turretFound).toBe(true);
  expect(defendInfo.techMeshes).toBeGreaterThanOrEqual(8);
  expect(defendInfo.jammerChildren).toBeGreaterThanOrEqual(4);
  expect(defendInfo.interactableCount).toBeGreaterThanOrEqual(1);

  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'cycle-04-props-defend.png') });

  expect(consoleErrors, `Console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
  expect(pageErrors, `Page errors:\n${pageErrors.join('\n')}`).toEqual([]);
});
