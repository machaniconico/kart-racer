// R3 受け入れテスト（S7）: Sound Polish E2E。SPEC のみから作成。S8 は編集禁止。
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

const BGM_KEY = 'pocket-circuit.bgm-volume.v1';
const SFX_KEY = 'pocket-circuit.sfx-volume.v1';
const MUTE_KEY = 'pocket-circuit.muted.v1';

const stored = (page: Page, key: string) => page.evaluate((name) => localStorage.getItem(name), key);

async function setTitleVolumes(page: Page): Promise<void> {
  await page.goto('./');
  await page.locator('#bgm-vol-title').fill('40');
  await page.locator('#sfx-vol-title').fill('65');
}

async function openPause(page: Page): Promise<void> {
  await page.locator('#start-race').click();
  await expect(page.locator('#race-screen')).toBeVisible();
  await page.locator('#pause-race').click();
  await expect(page.locator('#pause-dialog')).toBeVisible();
}

test('volume sliders persist across a reload', async ({ page }) => {
  await page.goto('./');
  const bgm = page.locator('#bgm-vol-title');
  const sfx = page.locator('#sfx-vol-title');
  await expect(bgm).toBeVisible();
  await expect(sfx).toBeVisible();
  await expect(bgm).toHaveValue('100');
  await expect(sfx).toHaveValue('100');

  await bgm.fill('40');
  await sfx.fill('65');
  expect(await stored(page, BGM_KEY)).toBe('40');
  expect(await stored(page, SFX_KEY)).toBe('65');
  await expect(page.locator('#bgm-vol-title-value')).toHaveText('40%');

  await page.reload();
  await expect(bgm).toHaveValue('40');
  await expect(sfx).toHaveValue('65');
  await expect(page.locator('#bgm-vol-title-value')).toHaveText('40%');
  await expect(page.locator('#sfx-vol-title-value')).toHaveText('65%');
});

test('the pause sliders mirror the title sliders', async ({ page }) => {
  await setTitleVolumes(page);
  await page.locator('#start-race').click();
  await expect(page.locator('#race-screen')).toBeVisible();
  await expect(page.locator('#bgm-vol-pause')).toHaveValue('40');
  await expect(page.locator('#sfx-vol-pause')).toHaveValue('65');

  await page.locator('#pause-race').click();
  await expect(page.locator('#pause-dialog')).toBeVisible();
  await page.locator('#sfx-vol-pause').fill('20');
  await expect(page.locator('#sfx-vol-title')).toHaveValue('20');
  expect(await stored(page, SFX_KEY)).toBe('20');
});

test('volume and mute stay independent', async ({ page }) => {
  await page.goto('./');
  const bgm = page.locator('#bgm-vol-title');
  await bgm.fill('30');
  await page.locator('#mute').click();
  await page.locator('#mute').click();
  await expect(bgm).toHaveValue('30');
  expect(await stored(page, BGM_KEY)).toBe('30');
  expect(await stored(page, MUTE_KEY)).toBe('false');
});

test('the pause dialog keeps focus inside with the new sliders', async ({ page }) => {
  await page.goto('./');
  await openPause(page);
  const sensVisible = await page.locator('#sens-pause').evaluate((el) => el.getClientRects().length > 0);
  const first = page.locator(sensVisible ? '#sens-pause' : '#assist-pause');
  const last = page.locator('#quit-race');

  await last.focus();
  await page.keyboard.press('Tab');
  await expect(first).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(last).toBeFocused();

  await page.locator('#bgm-vol-pause').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#sfx-vol-pause')).toBeFocused();
});

test('title volume sliders fit every phone and desktop viewport', async ({ page }) => {
  const viewports = [
    { width: 360, height: 640 },
    { width: 390, height: 844 },
    { width: 844, height: 390 },
    { width: 1280, height: 720 },
  ];
  for (const viewport of viewports) {
    const size = `${viewport.width}x${viewport.height}`;
    await page.setViewportSize(viewport);
    await page.goto('./');
    for (const selector of ['#bgm-vol-title', '#sfx-vol-title']) {
      const slider = page.locator(selector);
      await expect(slider).toBeVisible();
      const rect = await slider.evaluate((el) => {
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { width: r.width, left: r.left, right: r.right, viewportWidth: window.innerWidth };
      });
      expect(rect.width, `${size} ${selector} width`).toBeGreaterThanOrEqual(80);
      expect(rect.left, `${size} ${selector} left`).toBeGreaterThanOrEqual(0);
      expect(rect.right, `${size} ${selector} right`).toBeLessThanOrEqual(rect.viewportWidth);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${size} horizontal overflow`).toBeLessThanOrEqual(0);
  }
});
