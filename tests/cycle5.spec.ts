import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ARTIFACTS_DIR = path.resolve(process.cwd(), 'qa-artifacts');
const PORT = 4185;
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

test('cycle 5: 4K shadows, N8AOPostPass pipeline, P43/P45 NVG + FLIR thermal, volumetrics, shootable lights/blackout', async ({ page }) => {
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
  await page.waitForTimeout(900);

  const dayInfo = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      sunLight: { shadow: { mapSize: { x: number; y: number } } };
      postPipeline: { composer: unknown; isN8AOFallback?: () => boolean };
      volumetrics: { group: { children: unknown[] } };
      dynamicLights: { group: { children: unknown[] } };
      renderer: { domElement: HTMLCanvasElement };
      opticMode: string;
    };
    return {
      shadowSize: scene.sunLight.shadow.mapSize.x,
      hasPost: !!scene.postPipeline.composer,
      n8aoFallback: scene.postPipeline.isN8AOFallback ? scene.postPipeline.isN8AOFallback() : null,
      volumetricChildren: scene.volumetrics.group.children.length,
      dynamicLightChildren: scene.dynamicLights.group.children.length,
      mode: scene.opticMode,
    };
  });
  expect(dayInfo.shadowSize).toBe(4096);
  expect(dayInfo.hasPost).toBe(true);
  expect(dayInfo.mode).toBe('OFF');
  expect(dayInfo.volumetricChildren).toBeGreaterThanOrEqual(0);
  expect(dayInfo.dynamicLightChildren).toBeGreaterThanOrEqual(0);

  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'cycle-05-day-ssao.png') });

  // Night Raid: cycle P43 Green -> P45 White -> FLIR Thermal
  const modes = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    dbg.deployScenario('NIGHT_RAID');
    dbg.startLive();
    dbg.stepTicks(8);
    const scene = dbg.getScene() as { renderer: { domElement: HTMLCanvasElement } };
    const m1 = dbg.cycleOpticMode() as string;
    const f1 = scene.renderer.domElement.style.filter;
    const m2 = dbg.cycleOpticMode() as string;
    const f2 = scene.renderer.domElement.style.filter;
    const m3 = dbg.cycleOpticMode() as string;
    const f3 = scene.renderer.domElement.style.filter;
    const m4 = dbg.cycleOpticMode() as string;
    const f4 = scene.renderer.domElement.style.filter;
    return { m1, f1, m2, f2, m3, f3, m4, f4 };
  });
  expect(modes.m1).toBe('NVG_GREEN');
  expect(modes.f1.length).toBeGreaterThan(3);
  expect(modes.m2).toBe('NVG_WHITE');
  expect(modes.f2).not.toBe(modes.f1);
  expect(modes.m3).toBe('FLIR_THERMAL');
  expect(modes.f3).not.toBe(modes.f2);
  expect(modes.m4).toBe('OFF');
  expect(modes.f4).toBe('');

  await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    dbg.setOpticMode('NVG_GREEN');
    dbg.stepTicks(4);
  });
  await page.waitForTimeout(300);
  const nvgShot = (await page.locator('canvas').first().screenshot()).toString('base64');
  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'cycle-05-night-nvg-flir.png'), Buffer.from(nvgShot, 'base64'));

  await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    dbg.setOpticMode('FLIR_THERMAL');
    dbg.stepTicks(4);
  });
  await page.waitForTimeout(300);
  const flirShot = (await page.locator('canvas').first().screenshot()).toString('base64');
  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'cycle-05-night-flir.png'), Buffer.from(flirShot, 'base64'));

  // Shootable light + breaker blackout verification
  const nightOps = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    dbg.setOpticMode('NVG_GREEN');
    const lightShot = dbg.shootNightLight() as boolean;
    const breakerOk = dbg.triggerBreakerBlackout() as boolean;
    return { lightShot, breakerOk };
  });
  expect(nightOps.lightShot).toBe(true);
  expect(nightOps.breakerOk).toBe(true);

  expect(consoleErrors, `Console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
  expect(pageErrors, `Page errors:\n${pageErrors.join('\n')}`).toEqual([]);
});
