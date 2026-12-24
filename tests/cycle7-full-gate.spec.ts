import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ARTIFACTS_DIR = path.resolve(process.cwd(), 'qa-artifacts');
const PORT = 4187;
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

test('cycle 7 full ship gate: 3-map showcase, 3D portrait, HUD polish, AC-130 FLIR gore, replay & reload persistence', async ({ page }) => {
  test.setTimeout(480000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="barracks-screen"]');
  await page.waitForSelector('[data-testid="portrait-canvas"]', { timeout: 30000 });
  await page.waitForTimeout(500);

  // 1) Barracks: 3D live portrait
  const portrait = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="portrait-canvas"]');
    if (!c) return { ok: false };
    return { ok: c.width > 80 && c.height > 80, width: c.width, height: c.height };
  });
  expect(portrait.ok).toBe(true);
  const rosterCount = await page.locator('[data-testid="roster-op"]').count();
  expect(rosterCount).toBe(10);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'final-01-barracks-3d.png') });

  // 2) Operation Red Alley (Day + A-10 gun run + HUD polish + EW jammer warning)
  await page.locator('[data-testid="scenario-RAID"]').click();
  await page.locator('[data-testid="btn-deploy-solo"]').click();
  await page.waitForSelector('[data-testid="phase-badge"]');
  await page.locator('[data-testid="btn-ready-live"]').click();
  await expect(page.locator('[data-testid="phase-badge"]')).toContainText('LIVE');
  await page.waitForTimeout(700);

  for (const tid of [
    'compass-strip',
    'fire-support-bar',
    'fs-littlebird',
    'fs-a10',
    'fs-ac130',
    'fs-isr',
    'ew-warning',
    'follow-indicator',
    'optics-indicator',
  ]) {
    await expect(page.locator(`[data-testid="${tid}"]`)).toBeVisible();
  }
  await expect(page.locator('[data-testid="ew-warning"]')).toContainText(/EW JAMMED/i);

  const raidOut = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      cameraRig: { zoom(delta: number): void };
      focusCameraOn(x: number, z: number, instant?: boolean): void;
      getPerfTelemetry(): Record<string, number>;
    };
    const jammerKilled = dbg.killEwJammer() as boolean;
    const st = dbg.getState() as { operators: { x: number; z: number }[] };
    const op = st.operators[0];
    dbg.callAirstrike('A10_BRRRT', op.x + 3, op.z - 4, 1, 0.15);
    dbg.stepTicks(80);
    scene.focusCameraOn(op.x + 3, op.z - 4, true);
    scene.cameraRig.zoom(4);
    dbg.stepTicks(4);
    return { jammerKilled, perf: scene.getPerfTelemetry() };
  });
  expect(raidOut.jammerKilled).toBe(true);
  expect(raidOut.perf.drawCalls).toBeGreaterThan(0);
  expect(raidOut.perf.drawCalls).toBeLessThan(300);
  const geomAfterRaid = raidOut.perf.geometries;
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'final-02-red-alley-a10.png') });

  // 3) Annex 13 siege: Technical + AC-130 FLIR 105mm + vignettes
  const annexOut = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      getPerfTelemetry(): Record<string, number>;
      cameraRig: { zoom(delta: number): void };
      focusCameraOn(x: number, z: number, instant?: boolean): void;
      mapVignettes: { group: { children: unknown[] } };
    };
    dbg.deployScenario('DEFEND');
    dbg.startLive();
    dbg.spawnTechnical();
    dbg.stepTicks(10);
    const jammerKilled = dbg.killEwJammer() as boolean;
    dbg.callAc130Orbit(350);
    dbg.setOpticMode('FLIR_THERMAL');
    const st = dbg.getState() as {
      technicals: { x: number; z: number }[];
      ewJammers: { alive: boolean }[];
    };
    const tech = st.technicals[0];
    dbg.ac130Fire('105MM', tech ? tech.x : 30, tech ? tech.z : 30, 0);
    dbg.stepTicks(80);
    if (tech) scene.focusCameraOn(tech.x, tech.z, true);
    scene.cameraRig.zoom(-3);
    dbg.stepTicks(4);
    return {
      jammerKilled,
      techCount: st.technicals.length,
      vignettes: scene.mapVignettes.group.children.length,
      perf: scene.getPerfTelemetry(),
    };
  });
  expect(annexOut.jammerKilled).toBe(true);
  expect(annexOut.techCount).toBeGreaterThanOrEqual(1);
  expect(annexOut.vignettes).toBeGreaterThan(0);
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'final-03-annex13-siege-technical.png') });
  const geomAfterAnnex = annexOut.perf.geometries;

  // 4) Compound Zero: P43/P45 NVG + ISR Drone + Breaker Blackout + FLIR gore hero shot
  const nightOut = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      getPerfTelemetry(): Record<string, number>;
      renderer: { domElement: HTMLCanvasElement };
      setOpticMode(mode: string): void;
      cameraRig: { zoom(delta: number): void };
      focusCameraOn(x: number, z: number, instant?: boolean): void;
    };
    dbg.deployScenario('NIGHT_RAID');
    dbg.startLive();
    dbg.stepTicks(10);
    dbg.killEwJammer();
    const st = dbg.getState() as {
      operators: { x: number; z: number; playerId: string; id: string }[];
    };
    const op = st.operators[0];
    dbg.callIsrDrone(op.x + 5, op.z - 5, 16);
    dbg.setOpticMode('NVG_GREEN');
    const filterGreen = scene.renderer.domElement.style.filter;
    dbg.stepTicks(8);
    const lightShot = dbg.shootNightLight() as boolean;
    const breakerOk = dbg.triggerBreakerBlackout() as boolean;
    // P45 white check
    dbg.setOpticMode('NVG_WHITE');
    const filterWhite = scene.renderer.domElement.style.filter;
    dbg.setOpticMode('NVG_GREEN');
    if (op) scene.focusCameraOn(op.x + 2, op.z - 2, true);
    scene.cameraRig.zoom(3);
    dbg.stepTicks(4);
    return {
      filterGreen,
      filterWhite,
      lightShot,
      breakerOk,
      vignettes: 0,
      isr: dbg.getAirSupportInfo(),
      perf: scene.getPerfTelemetry(),
    };
  });
  expect(nightOut.filterGreen.length).toBeGreaterThan(3);
  expect(nightOut.filterWhite).not.toBe(nightOut.filterGreen);
  expect(nightOut.lightShot).toBe(true);
  expect(nightOut.breakerOk).toBe(true);
  expect((nightOut.isr as { isrActive: boolean }).isrActive).toBe(true);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'final-04-compound-zero-nvg.png') });
  const geomAfterNight = nightOut.perf.geometries;
  // Reload the same NIGHT_RAID map twice and audit GPU geometry/texture stability (no leak)
  const reloadInfo = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      getPerfTelemetry(): Record<string, number>;
      syncAndRender(st: unknown, pid: string, dt: number): void;
    };
    dbg.deployScenario('NIGHT_RAID');
    dbg.startLive();
    dbg.stepTicks(6);
    scene.syncAndRender(dbg.getState(), dbg.getPlayerId(), 0.05);
    const first = scene.getPerfTelemetry();
    dbg.deployScenario('NIGHT_RAID');
    dbg.startLive();
    dbg.stepTicks(6);
    scene.syncAndRender(dbg.getState(), dbg.getPlayerId(), 0.05);
    const second = scene.getPerfTelemetry();
    return { first, second };
  });
  expect(Math.abs(reloadInfo.second.geometries - reloadInfo.first.geometries)).toBeLessThanOrEqual(10);
  expect(Math.abs(reloadInfo.second.textures - reloadInfo.first.textures)).toBeLessThanOrEqual(4);
  void geomAfterNight;

  // 5) FLIR AC-130 + 18+ gore showcase hero shot
  await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      setOpticMode(mode: string): void;
      focusCameraOn(x: number, z: number, instant?: boolean): void;
      cameraRig: { zoom(delta: number): void };
      syncAndRender(st: unknown, pid: string, dt: number): void;
    };
    const st = dbg.getState() as { operators: { x: number; z: number }[] };
    const op = st.operators[0];
    dbg.killEwJammer();
    dbg.callAc130Orbit(300);
    dbg.ac130Fire('105MM', op.x + 3, op.z - 3, 0);
    scene.setOpticMode('FLIR_THERMAL');
    dbg.triggerGoreShowcase();
    dbg.stepTicks(70);
    dbg.triggerGoreShowcase();
    scene.focusCameraOn(op.x + 2, op.z - 2, true);
    scene.cameraRig.zoom(3);
    for (let i = 0; i < 6; i++) scene.syncAndRender(dbg.getState(), dbg.getPlayerId(), 0.05);
  });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'final-06-ac130-flir-gore.png') });

  const telemetry = await page.evaluate(() => (window as unknown as Record<string, Record<string, number>>).__SANDLINE_PERF__);
  expect(telemetry).toBeTruthy();
  expect(typeof telemetry.drawCalls).toBe('number');
  expect(telemetry.drawCalls).toBeLessThan(300);
  expect(typeof telemetry.fps).toBe('number');
  expect(telemetry.geometries).toBeGreaterThan(0);
  expect(telemetry.textures).toBeGreaterThan(0);

  // 6) Finish mission -> Debrief -> After-Action Tape Replay -> reload persistence
  await page.evaluate(async () => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    dbg.triggerCombatAndGore();
    dbg.triggerActiveOpKia();
    await dbg.finishMission('VICTORY');
  });
  await expect(page.locator('[data-testid="debrief-modal"]')).toBeVisible();
  await page.locator('[data-testid="btn-watch-tape"]').click();
  await expect(page.locator('[data-testid="replay-bar"]')).toBeVisible();
  await page.locator('[data-testid="replay-slow"]').click();
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'final-05-after-action-tape.png') });
  await page.locator('[data-testid="replay-exit"]').click();
  await expect(page.locator('[data-testid="debrief-modal"]')).toBeVisible();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="barracks-screen"]');
  await page.locator('[data-testid="tab-memorial"]').click();
  await expect(page.locator('.memorial-card').first()).toBeVisible();

  expect(consoleErrors, `Console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
  expect(pageErrors, `Page errors:\n${pageErrors.join('\n')}`).toEqual([]);
});
