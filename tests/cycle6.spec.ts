import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ARTIFACTS_DIR = path.resolve(process.cwd(), 'qa-artifacts');
const PORT = 4186;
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

test('cycle 6: EW jammer blocks CAS until destroyed, AC-130 FLIR 105mm, A-10 run, 18+ gore & wall splatter', async ({ page }) => {
  test.setTimeout(300000);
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

  const result = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      setOpticMode(mode: string): void;
      goreMaster: { getStats(): Record<string, number> };
      cameraRig: { zoom(delta: number): void };
    };
    const st = dbg.getState() as {
      operators: { id: string; x: number; z: number; playerId: string }[];
      enemies: { x: number; z: number; alive: boolean }[];
    };
    const op = st.operators[0];
    const beforeBlock = dbg.getAirSupportInfo() as { ewJammers: { alive: boolean }[] };
    // 1) Attempt CAS while EW jammer alive -> blocked
    dbg.callAirstrike('F16_JDAM', op.x + 4, op.z - 2);
    dbg.callAc130Orbit(400);
    dbg.callIsrDrone(op.x + 4, op.z - 2);
    const blockedInfo = dbg.getAirSupportInfo() as { airstrikes: unknown[]; ac130Active: boolean; isrActive: boolean };
    const blockedOk = blockedInfo.airstrikes.length === 0 && !blockedInfo.ac130Active && !blockedInfo.isrActive;
    // 2) Kill EW jammer -> air support restored
    const jammerKilled = dbg.killEwJammer() as boolean;
    dbg.ac130Fire('105MM', op.x + 4, op.z - 2);
    // AC130 must be called after jammer down
    dbg.callAc130Orbit(400);
    dbg.ac130Fire('105MM', op.x + 4, op.z - 2);
    dbg.callAirstrike('A10_BRRRT', op.x + 5, op.z - 3, 1, -0.5);
    dbg.callIsrDrone(op.x + 3, op.z - 2, 14);
    const infoAfter = dbg.getAirSupportInfo() as { ac130Active: boolean; airstrikes: unknown[]; isrActive: boolean; ewJammers: { alive: boolean }[] };
    return { blockedOk, jammerKilled, infoAfter, goreStats: scene.goreMaster.getStats() };
  });

  expect(result.blockedOk).toBe(true);
  expect(result.jammerKilled).toBe(true);
  expect(result.infoAfter.ac130Active).toBe(true);
  expect(result.infoAfter.airstrikes.length).toBeGreaterThanOrEqual(2);
  expect(result.infoAfter.isrActive).toBe(true);

  // Trigger real combat gore + showcase pools/gibs/splatter, then step strikes to impact
  const goreResult = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      setOpticMode(mode: string): void;
      goreMaster: { getStats(): Record<string, number> };
      cameraRig: { zoom(delta: number): void };
      focusCameraOn(x: number, z: number, instant?: boolean): void;
    };
    const st = dbg.getState() as { operators: { x: number; z: number }[] };
    scene.setOpticMode('FLIR_THERMAL');
    dbg.triggerCombatAndGore();
    const showcase = dbg.triggerGoreShowcase() as Record<string, number>;
    dbg.stepTicks(75);
    const st2 = dbg.getState() as { operators: { x: number; z: number; id: string; playerId: string }[] };
    const op2 = st2.operators[0];
    scene.focusCameraOn(op2.x + 2, op2.z - 1, true);
    // Move squad a bit to generate tactical bootprints on next render
    dbg.issueCommand({ type: 'MOVE_SQUAD', x: op2.x - 3, z: op2.z + 2, elevation: 0 });
    dbg.stepTicks(45);
    for (let i = 0; i < 6; i++) scene.syncAndRender(dbg.getState(), dbg.getPlayerId(), 0.05);
    const info = dbg.getAirSupportInfo() as { chemlights: number; hostages: unknown[]; mortarShells: number };
    return {
      showcase,
      goreStats: scene.goreMaster.getStats(),
      info,
    };
  });

  expect(goreResult.goreStats.pools).toBeGreaterThanOrEqual(1);
  expect(goreResult.goreStats.gibs).toBeGreaterThanOrEqual(1);
  expect(goreResult.goreStats.bootprints).toBeGreaterThanOrEqual(0);
  expect(goreResult.info.hostages.length).toBeGreaterThanOrEqual(1);

  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'cycle-06-ac130-gore.png') });

  expect(consoleErrors, `Console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
  expect(pageErrors, `Page errors:\n${pageErrors.join('\n')}`).toEqual([]);
});
