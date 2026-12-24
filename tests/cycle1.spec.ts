import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ARTIFACTS_DIR = path.resolve(process.cwd(), 'qa-artifacts');
const PORT = 4181;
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

test('cycle 1: tighter zoom, follow-cam, Door Kickers FoW shroud, seamless merged walls', async ({ page }) => {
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
  await expect(page.locator('[data-testid="phase-badge"]')).toContainText('PLANNING');

  // Start live and let the camera rig settle
  await page.locator('[data-testid="btn-ready-live"]').click();
  await expect(page.locator('[data-testid="phase-badge"]')).toContainText('LIVE');
  await page.waitForTimeout(600);

  const info = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      cameraRig: {
        camera: { top: number; left: number; right: number; bottom: number };
        isFollowLocked(): boolean;
      };
      fow: { isWorldPointVisible(x: number, z: number): boolean };
      arch: { getWallMeshes(): unknown[] };
      camera: { top: number };
    };
    const state = dbg.getState() as {
      operators: { x: number; z: number; healthState: string }[];
      map: { ground: string[]; wallMaterials: string[] };
    };
    const op = state.operators.find((o) => o.healthState !== 'KIA')!;
    const wallTiles = state.map.ground.filter((g) => g === 'WALL').length;
    // Pan manually -> yields follow-cam; snap -> re-engages
    const beforePanLock = scene.cameraRig.isFollowLocked();
    const topBefore = scene.camera.top;
    scene.cameraRig.pan(12, 0);
    const afterPanLock = scene.cameraRig.isFollowLocked();
    scene.cameraRig.snapToActive();
    const afterSnapLock = scene.cameraRig.isFollowLocked();
    // FoW probe: operator tile visible, far corner hidden
    const nearVisible = scene.fow.isWorldPointVisible(op.x, op.z);
    const farVisible = scene.fow.isWorldPointVisible(3, 3);
    return {
      topBefore,
      wallMeshCount: scene.arch.getWallMeshes().length,
      wallTiles,
      beforePanLock,
      afterPanLock,
      afterSnapLock,
      nearVisible,
      farVisible,
      opX: op.x,
      opZ: op.z,
    };
  });

  // Tighter zoom frustum (half height ~14.5 vs old 24)
  expect(info.topBefore).toBeGreaterThan(8);
  expect(info.topBefore).toBeLessThan(16);
  // Follow-cam semantics
  expect(info.beforePanLock).toBe(true);
  expect(info.afterPanLock).toBe(false);
  expect(info.afterSnapLock).toBe(true);
  // Seamless merged walls: far fewer meshes than wall tiles
  expect(info.wallMeshCount).toBeGreaterThan(0);
  expect(info.wallMeshCount).toBeLessThan(info.wallTiles);
  // FoW visibility probe
  expect(info.nearVisible).toBe(true);
  expect(info.farVisible).toBe(false);

  // Screenshot Raid FoW
  const canvas = page.locator('canvas').first();
  const shotB64 = (await canvas.screenshot()).toString('base64');
  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'cycle-01-raid-fow.png'), Buffer.from(shotB64, 'base64'));

  // Luminance delta: visible zone around op is brighter than murky unseen shroud
  const lum = await page.evaluate(
    async ({ b64, opX, opZ }) => {
      const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
      const scene = dbg.getScene() as {
        camera: { position: { clone(): { set(x: number, y: number, z: number): { project(cam: unknown): { x: number; y: number } } } } };
        renderer: { domElement: HTMLCanvasElement };
      };
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const sample = (wx: number, wz: number, y: number) => {
        const v = scene.camera.position.clone().set(wx, y, wz).project(scene.camera);
        const px = Math.max(2, Math.min(img.width - 3, Math.round((v.x * 0.5 + 0.5) * img.width)));
        const py = Math.max(2, Math.min(img.height - 3, Math.round((-v.y * 0.5 + 0.5) * img.height)));
        const d = ctx.getImageData(px - 2, py - 2, 5, 5).data;
        let total = 0;
        for (let i = 0; i < d.length; i += 4) total += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        return total / 25;
      };
      // sample around operator and around far hidden tile center (3,3 world ~ tile 1,1)
      return { visibleLum: sample(opX, opZ, 0.1), hiddenLum: sample(3.5, 3.5, 0.1) };
    },
    { b64: shotB64, opX: info.opX, opZ: info.opZ }
  );
  expect(lum.visibleLum).toBeGreaterThan(0);
  expect(lum.hiddenLum).toBeLessThan(lum.visibleLum);

  // Night Raid FoW screenshot
  await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    dbg.deployScenario('NIGHT_RAID');
    dbg.startLive();
    dbg.stepTicks(10);
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'cycle-01-night-fow.png') });

  expect(consoleErrors, `Console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
  expect(pageErrors, `Page errors:\n${pageErrors.join('\n')}`).toEqual([]);
});
