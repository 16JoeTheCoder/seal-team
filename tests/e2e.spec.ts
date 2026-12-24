import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ARTIFACTS_DIR = path.resolve(process.cwd(), 'qa-artifacts');
const DEV_PORT = 4179;
const BASE_URL = `http://127.0.0.1:${DEV_PORT}`;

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
  throw new Error(`Vite dev server did not become ready at ${url}`);
}

test.beforeAll(async () => {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  viteProc = spawn(
    'node',
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(DEV_PORT), '--strictPort'],
    {
      stdio: 'pipe',
      env: { ...process.env },
    }
  );
  await waitForServer(BASE_URL);
});

test.afterAll(async () => {
  if (viteProc) {
    viteProc.kill('SIGTERM');
    viteProc = null;
  }
});

test('full E2E + Addendum #1 & #2: barracks, Raid/gore/CAS/ECG, Night NVG/lights/breaker, breach/hazards, replay tape, debrief persistence', async ({ page }) => {
  test.setTimeout(480000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="barracks-screen"]');

  // 1) Barracks renders 10 operators + Dossier
  const ops = page.locator('[data-testid="roster-op"]');
  await expect(ops).toHaveCount(10);
  await ops.nth(1).locator('.op-row-info').click();
  await expect(page.locator('[data-testid="operator-dossier"]')).toBeVisible();
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, '01-barracks.png') });

  // 2) Deploy 5 ops into Operation Red Alley (Raid)
  await page.locator('[data-testid="scenario-RAID"]').click();
  const deployBtn = page.locator('[data-testid="btn-deploy-solo"]');
  await expect(deployBtn).toContainText('5 OPS');
  await deployBtn.click();

  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await expect(page.locator('[data-testid="phase-badge"]')).toContainText('PLANNING');

  // Verify Three.js canvas renders non-blank pixels
  const shotB64 = (await canvas.screenshot()).toString('base64');
  const variance = await page.evaluate(async (b64: string) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    let sumSq = 0;
    let count = 0;
    let nonBlack = 0;
    for (let i = 0; i < data.length; i += 64) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      sum += lum;
      sumSq += lum * lum;
      if (lum > 8) nonBlack++;
      count++;
    }
    const mean = sum / count;
    return { stdDev: Math.sqrt(Math.max(0, sumSq / count - mean * mean)), nonZeroRatio: nonBlack / count };
  }, shotB64);
  expect(variance.stdDev).toBeGreaterThan(5);
  expect(variance.nonZeroRatio).toBeGreaterThan(0.1);

  // 3) Click READY directly (verifies zero-churn HUD fix!)
  await page.locator('[data-testid="btn-ready-live"]').click();
  await expect(page.locator('[data-testid="phase-badge"]')).toContainText('LIVE');

  // Issue movement/breach/aim orders + trigger combat & gore
  await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const state = dbg.getState() as { operators: { id: string }[]; map: { doors: { id: string }[] } };
    const opId = state.operators[0].id;
    const doorId = state.map.doors[0]?.id;
    dbg.issueCommand({ type: 'MOVE_SQUAD', x: 14, z: 14, elevation: 0 });
    dbg.issueCommand({ type: 'AIM_SECTOR', opId, x: 20, z: 15 });
    if (doorId) dbg.issueCommand({ type: 'BREACH_FLASH', opId, doorId });
    dbg.stepTicks(15);
  });

  const goreStats = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    return dbg.triggerCombatAndGore() as Record<string, number>;
  });
  expect(Object.values(goreStats).reduce((a, b) => a + (typeof b === 'number' ? b : 0), 0)).toBeGreaterThan(0);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, '02-raid-live-gore.png') });

  // 4) Addendum #1: ECG canvas non-blank & CALL_CAS_STRAFE
  const ecgCanvas = page.locator('[data-testid="ecg-canvas"]');
  await expect(ecgCanvas).toBeVisible();
  const ecgNonBlank = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="ecg-canvas"]');
    if (!c) return 0;
    const ctx = c.getContext('2d');
    if (!ctx) return 0;
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let bright = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] + d[i + 1] + d[i + 2] > 60) bright++;
    }
    return bright;
  });
  expect(ecgNonBlank).toBeGreaterThan(20);

  const casRes = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    return dbg.callCasStrafe() as { casRuns: number };
  });
  expect(casRes.casRuns).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, '05-cas-strafe-and-ecg.png') });

  // 5) Addendum #2: Breach MUD_BRICK wall + verify PROPANE_TANK / PARKED_CAR / FUEL_DRUM detonation + firePools
  const breachRes = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const st = dbg.getState() as {
      hazards: { id: string; kind: string; state: string }[];
      firePools: unknown[];
    };
    const b = dbg.breachMudBrickWall() as { collapsed: boolean } | null;
    const h = (
      dbg.detonateHazard('PROPANE_TANK') ??
      dbg.detonateHazard('PARKED_CAR') ??
      dbg.detonateHazard('FUEL_DRUM')
    ) as { state: string; firePools: number } | null;
    const alreadyDetonated = st.hazards.some(
      (x) => (x.kind === 'PROPANE_TANK' || x.kind === 'PARKED_CAR') && x.state === 'DETONATED'
    );
    return {
      b,
      state: h?.state ?? (alreadyDetonated ? 'DETONATED' : 'MISSING'),
      firePools: h?.firePools ?? st.firePools.length,
    };
  });
  expect(breachRes.b?.collapsed).toBe(true);
  expect(breachRes.state).toBe('DETONATED');
  expect(breachRes.firePools).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, '06-breach-and-hazards.png') });

  // Trigger active op KIA and assert Captain-hop
  const kiaResult = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    return dbg.triggerActiveOpKia() as {
      prevActiveId: string;
      newActiveId: string;
      deadOpHealthState: string;
      hopEvent: { kind: string } | null;
    };
  });
  expect(kiaResult.deadOpHealthState).toBe('KIA');
  expect(kiaResult.newActiveId).not.toBe(kiaResult.prevActiveId);
  expect(kiaResult.hopEvent?.kind).toBe('CAPTAIN_HOP');

  // 6) Switch to Compound Zero (Night Raid), click NVG button directly, verify no stale radio log, shoot light + breaker blackout
  await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    dbg.deployScenario('NIGHT_RAID');
    dbg.startLive();
    dbg.stepTicks(10);
  });

  const radioText = await page.locator('[data-testid="radio-log"]').innerText();
  expect(radioText).not.toContain('Operation Red Alley');

  const nvgBtn = page.locator('[data-testid="btn-nvg"]');
  await expect(nvgBtn).toBeVisible();
  await nvgBtn.click();
  await expect(nvgBtn).toContainText('ON');
  const nightChecks = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const nvgOn = dbg.isNvgEnabled() as boolean;
    const lightShot = dbg.shootNightLight() as boolean;
    const breakerOk = dbg.triggerBreakerBlackout() as boolean;
    dbg.stepTicks(4);
    return { nvgOn, lightShot, breakerOk };
  });
  expect(nightChecks.nvgOn).toBe(true);
  expect(nightChecks.lightShot).toBe(true);
  expect(nightChecks.breakerOk).toBe(true);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, '03-night-nvg.png') });

  // 7) Finish mission -> Debrief -> WATCH AFTER-ACTION TAPE -> Exit -> Reload persistence
  await page.evaluate(async () => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    dbg.triggerCombatAndGore();
    dbg.triggerActiveOpKia();
    await dbg.finishMission('VICTORY');
  });

  await expect(page.locator('[data-testid="debrief-modal"]')).toBeVisible();
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, '04-debrief-dossier.png') });

  const watchTapeBtn = page.locator('[data-testid="btn-watch-tape"]');
  await expect(watchTapeBtn).toBeVisible();
  await watchTapeBtn.click();
  await expect(page.locator('[data-testid="replay-bar"]')).toBeVisible();
  const replayActive = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    return dbg.isReplayActive() as boolean;
  });
  expect(replayActive).toBe(true);

  await page.locator('[data-testid="replay-exit"]').click();
  await expect(page.locator('[data-testid="debrief-modal"]')).toBeVisible();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="barracks-screen"]');
  await page.locator('[data-testid="tab-memorial"]').click();
  const memorialList = page.locator('[data-testid="memorial-list"]');
  await expect(memorialList).toBeVisible();
  await expect(memorialList.locator('.memorial-card').first()).toBeVisible();

  // Zero console / uncaught page errors
  expect(consoleErrors, `Console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
  expect(pageErrors, `Page errors:\n${pageErrors.join('\n')}`).toEqual([]);
});
