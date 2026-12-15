/** @module dashboard/test/e2e/affordances.e2e — real-browser guards: a focused control paints a 2px outline, the pointer over a row's URL text hits the row link, no page scrolls sideways at tablet widths, and the channel platform cards do not squeeze their facts onto two lines at 1024px; skips cleanly without a daemon */
import { expect, type Page, test } from '@playwright/test';

const baseUrl = process.env['BROWSERHIVE_E2E_URL'];
const seedPassword = process.env['BROWSERHIVE_E2E_PASSWORD'];
const rotatedPassword = `${seedPassword ?? ''}-rotated-e2e`;

/**
 * Signs in over REST with the seed or, when an earlier spec rotated it, the rotated password. A seed
 * session must change its password before any page renders, so the seed is rotated here too.
 */
async function signIn(page: Page): Promise<void> {
  const headers = { origin: baseUrl ?? '' };
  for (const password of [seedPassword ?? '', rotatedPassword]) {
    const response = await page.request.post('/api/v1/auth/login', { data: { password }, headers });
    if (!response.ok()) continue;
    const body = (await response.json()) as { must_change_password?: boolean };
    if (body.must_change_password === true) {
      const changed = await page.request.post('/api/v1/auth/change-password', {
        data: { current_password: password, new_password: rotatedPassword },
        headers,
      });
      if (!changed.ok()) throw new Error(`seed rotation failed: ${changed.status()}`);
      const again = await page.request.post('/api/v1/auth/login', {
        data: { password: rotatedPassword },
        headers,
      });
      if (!again.ok()) throw new Error(`sign-in after rotation failed: ${again.status()}`);
    }
    return;
  }
  throw new Error('sign-in failed with both the seed and the rotated password');
}

test.describe('affordances', () => {
  test.skip(
    baseUrl === undefined || seedPassword === undefined,
    'BROWSERHIVE_E2E_URL / BROWSERHIVE_E2E_PASSWORD not set',
  );

  test('keyboard focus paints a visible 2px ring on buttons, toggles and tabs', async ({
    page,
  }) => {
    await signIn(page);
    await page.goto('/sessions');
    await expect(page.getByRole('heading', { level: 1, name: 'Sessions' })).toBeVisible();
    const offenders: string[] = [];
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      const stop = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (el === null || el === document.body || el.matches('input, textarea')) return null;
        const style = getComputedStyle(el);
        return {
          name: el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30) ?? el.tagName,
          ok: style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= 2,
        };
      });
      if (stop !== null && !stop.ok) offenders.push(stop.name);
    }
    expect(offenders).toEqual([]);
  });

  test('a click on a row URL opens the row', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'phone', 'tables render as cards on phones');
    await signIn(page);
    await page.goto('/websites');
    const url = page.locator('tbody [data-url]').first();
    await url.waitFor({ timeout: 10_000 }).catch(() => undefined);
    test.skip((await url.count()) === 0, 'no page visits in this data dir');
    const box = await url.boundingBox();
    if (box === null) throw new Error('URL cell not laid out');
    const hit = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.hasAttribute('data-row-link') ?? false,
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    );
    expect(hit).toBe(true);
  });

  // Spec 04 §1 principle 3 and §10: no horizontal document overflow. Tablet widths are where a
  // table first shows its action columns while the sidebar still takes 240px.
  for (const width of [768, 1024]) {
    test(`no page scrolls sideways at ${width}px`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name === 'phone', 'a tablet width on the desktop browser');
      await signIn(page);
      await page.setViewportSize({ width, height: 900 });
      const offenders: string[] = [];
      for (const path of ['/overview', '/sessions', '/saved-logins', '/websites', '/system']) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await page.waitForLoadState('networkidle').catch(() => undefined);
        const extra = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        if (extra > 0) offenders.push(`${path} +${extra}px`);
      }
      expect(offenders).toEqual([]);
    });
  }

  test('the saved-login delete button is in view at 1024px (spec 04 §12.7.1)', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name === 'phone', 'a tablet width on the desktop browser');
    await signIn(page);
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.goto('/saved-logins');
    const remove = page.getByRole('button', { name: /^Delete saved login/ }).first();
    await expect(remove).toBeVisible();
    const box = await remove.boundingBox();
    const surface = await page.getByRole('region', { name: 'Saved logins' }).boundingBox();
    if (box === null || surface === null) throw new Error('not laid out');
    expect(box.x + box.width).toBeLessThanOrEqual(surface.x + surface.width);
  });

  test('channel platform cards keep their facts on one line at 1024px', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name === 'phone', 'a tablet width on the desktop browser');
    await signIn(page);
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.goto('/notifications/channels/new');
    const card = page.locator('label:has(input[value="telegram"])');
    await expect(card).toBeVisible();
    // The fact chips are `leading-5` (20px): a taller chip wrapped because the column is too narrow.
    const tallest = await card
      .locator('.rounded-full')
      .evaluateAll((chips) => Math.max(...chips.map((c) => c.getBoundingClientRect().height)));
    expect(tallest).toBeLessThanOrEqual(24);
  });
});
