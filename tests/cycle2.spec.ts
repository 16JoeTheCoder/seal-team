import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ARTIFACTS_DIR = path.resolve(process.cwd(), 'qa-artifacts');
const PORT = 4182;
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

test('cycle 2: 1024px procedural PBR library, curbs/cables street grounding, draw calls budget', async ({ page }) => {
  test.setTimeout(260000);
  const consoleErrors: string[] = [];
  const webglWarnings: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (m) => {
    const text = m.text();
    if (m.type() === 'error') consoleErrors.push(text);
    if (m.type() === 'warning' && /webgl|shader|three\.|gl_/i.test(text)) webglWarnings.push(text);
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="barracks-screen"]');
  await page.locator('[data-testid="scenario-RAID"]').click();
  await page.locator('[data-testid="btn-deploy-solo"]').click();
  await page.waitForSelector('[data-testid="phase-badge"]');
  await page.locator('[data-testid="btn-ready-live"]').click();
  await page.waitForTimeout(800);

  const info = await page.evaluate(() => {
    const dbg = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>).__SANDLINE_DEBUG__;
    const scene = dbg.getScene() as {
      pbrRegistry: Record<string, { map: { image: { width: number; height: number } }; normalMap: { image: { width: number } }; roughnessMap: { image: { width: number } } }>;
      renderer: { info: { render: { calls: number; triangles: number } } };
      getPerfTelemetry(): { drawCalls: number; triangles: number; geometries: number; textures: number; fps: number };
      streetDressing: { group: { children: unknown[] } };
      alleyClutter: { group: { children: { children?: unknown[]; castShadow?: boolean }[] } };
      scene: { traverse(cb: (o: { isInstancedMesh?: boolean; castShadow?: boolean }) => void): void };
    };
    const registry = Object.entries(scene.pbrRegistry).map(([key, set]) => ({
      key,
      size: set.map.image.width,
      hasNormal: !!set.normalMap,
      hasRoughness: !!set.roughnessMap,
    }));
    let instancedCount = 0;
    let shadowCasters = 0;
    scene.scene.traverse((o) => {
      if (o.isInstancedMesh) instancedCount++;
      if (o.castShadow) shadowCasters++;
    });
    return {
      registry,
      drawCalls: scene.getPerfTelemetry().drawCalls,
      triangles: scene.getPerfTelemetry().triangles,
      streetChildren: scene.streetDressing.group.children.length,
      clutterChildren: scene.alleyClutter.group.children.length,
      instancedCount,
      shadowCasters,
    };
  });

  // 10 PBR material sets, 1024/512 resolution, all with normal + roughness
  expect(info.registry.length).toBe(10);
  for (const set of info.registry) {
    expect(set.size, `${set.key} resolution`).toBeGreaterThanOrEqual(512);
    expect(set.hasNormal).toBe(true);
    expect(set.hasRoughness).toBe(true);
  }
  const bigOnes = info.registry.filter((r) => r.size >= 1024);
  expect(bigOnes.length).toBeGreaterThanOrEqual(6);
  // Street grounding & alley clutter wired and instanced/batched
  expect(info.streetChildren).toBeGreaterThan(0);
  expect(info.clutterChildren).toBeGreaterThan(0);
  expect(info.instancedCount).toBeGreaterThanOrEqual(3);
  expect(info.shadowCasters).toBeGreaterThan(10);
  // Draw call budget (EffectComposer reports final fullscreen pass in renderer.info)
  expect(info.drawCalls).toBeLessThan(250);
  expect(info.drawCalls).toBeGreaterThanOrEqual(1);

  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'cycle-02-pbr-streets.png') });

  expect(consoleErrors, `Console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
  expect(webglWarnings, `WebGL warnings:\n${webglWarnings.join('\n')}`).toEqual([]);
  expect(pageErrors, `Page errors:\n${pageErrors.join('\n')}`).toEqual([]);
});
