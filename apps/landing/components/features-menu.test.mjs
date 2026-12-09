import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { launchChromium } from '../lib/browser.mjs';

// Run after `LANDING_FEATURE_PAGES=1 pnpm build`; serves the built HTML through browser interception.
const root = fileURLToPath(new URL('../', import.meta.url));
const built = existsSync(`${root}.next/server/app/features/environments.html`);

const serve = page => page.route('**/*', async route => {
  const url = new URL(route.request().url());
  // No RSC payloads here, so a link click falls back to a full page load.
  if (url.searchParams.has('_rsc')) return route.abort();
  const path = url.pathname;
  const file = path.startsWith('/_next/static/') ? `${root}.next/static/${path.slice(14)}`
    : path.includes('.') ? `${root}public${path}`
    : `${root}.next/server/app${path === '/' ? '/index' : path}.html`;
  try {
    const contentType = file.endsWith('.html') ? 'text/html' : file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'application/javascript' : file.endsWith('.woff2') ? 'font/woff2' : file.endsWith('.png') ? 'image/png' : 'image/svg+xml';
    await route.fulfill({ body: await readFile(file), contentType });
  } catch { await route.abort(); }
});

test('Features menu survives a diagonal move, closes on a sideways one, and works from the keyboard', { skip: !built && 'build with LANDING_FEATURE_PAGES=1' }, async () => {
  const browser = await launchChromium();
  const page = await browser.newPage({ viewport: { width: 1560, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await serve(page);
  try {
    await page.goto('https://convoy.localhost/features/environments');
    const nav = page.locator('header nav');
    const trigger = nav.getByText('Features', { exact: true });
    const menu = page.locator('[data-features-menu]');
    const state = () => menu.getAttribute('data-features-menu');
    const center = async locator => {
      const box = await locator.boundingBox();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const settle = () => page.waitForTimeout(450); // three times the close delay
    const from = await center(trigger);
    // The hover handler exists only after hydration, so retry until the menu opens.
    const hoverTrigger = async () => {
      for (let attempt = 0; attempt < 50 && (attempt === 0 || await state() !== 'open'); attempt++) {
        await page.mouse.move(from.x, 600);
        await page.mouse.move(from.x, from.y, { steps: 3 });
        await page.waitForTimeout(100);
      }
      assert.equal(await state(), 'open', 'hovering Features opens the menu');
    };

    assert.equal(await state(), 'closed');
    assert.equal(await menu.locator('a').count(), 9);
    // Copy rule: every tagline fills two lines at the menu's full 1200px width, never one or three.
    const lines = await menu.locator('a span.min-w-0 > span:last-child').evaluateAll(taglines => taglines.map(tagline => {
      const range = document.createRange();
      range.selectNodeContents(tagline);
      return `${new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size} ${tagline.textContent}`;
    }));
    assert.equal(lines.length, 9);
    assert.deepEqual(lines.filter(line => !line.startsWith('2 ')), [], 'taglines wrap to exactly two lines');
    // An <img> SVG can stay a blurry bitmap in the fading panel; inline <use> draws as vector.
    assert.equal(await menu.locator('img').count(), 0, 'icons are inline SVG, not images');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-features-menu] svg use')].filter(use => use.getBBox().width > 0).length === 9, null, { timeout: 5000 }).catch(() => {});
    assert.equal(await menu.locator('svg use').evaluateAll(uses => uses.filter(use => use.getBBox().width > 0).length), 9, 'every item\'s icon loads');
    assert.equal(await menu.getByRole('link').count(), 0, 'closed menu is hidden from pointer and keyboard');

    await hoverTrigger();
    // The grid's cells start at fractional pixels; each icon is moved onto a whole one so it stays sharp.
    const icons = await menu.locator('li svg').evaluateAll(svgs => svgs.map(svg => {
      const box = svg.getBoundingClientRect();
      return [box.x, box.y].map(n => Math.abs(n * devicePixelRatio - Math.round(n * devicePixelRatio)) < 0.01);
    }));
    assert.equal(icons.length, 9);
    assert.deepEqual(icons.filter(([x, y]) => !x || !y).length, 0, 'every icon sits on a whole device pixel');

    // Each icon fades to its own color while its item is hovered, and back to grey after.
    const iconColor = item => item.locator('svg').evaluate(svg => getComputedStyle(svg).color);
    const items = menu.locator('li a');
    const resting = await iconColor(items.first());
    assert.notEqual(await items.first().locator('svg').evaluate(svg => getComputedStyle(svg).transitionDuration), '0s', 'the color fades');
    const hovered = [];
    for (const item of await items.all()) {
      await item.hover();
      await page.waitForTimeout(350);
      hovered.push(await iconColor(item));
    }
    assert.equal(new Set(hovered).size, 9, `every icon has its own hover color: ${hovered}`);
    assert.ok(!hovered.includes(resting), 'a hovered icon leaves the resting grey');
    await page.mouse.move(from.x, from.y);
    await page.waitForTimeout(350);
    assert.equal(await iconColor(items.last()), resting, 'the icon fades back when the pointer leaves');

    for (const name of ['Tasks and lists', 'Pull requests']) {
      await hoverTrigger();
      const item = menu.getByRole('link', { name });
      const to = await center(item);
      const panelTop = (await menu.boundingBox()).y;
      // Stop in the header strip between the links and the panel, on the straight line to the item.
      const pauseY = panelTop - 6;
      const pauseX = from.x + (to.x - from.x) * (pauseY - from.y) / (to.y - from.y);
      await page.mouse.move(pauseX, pauseY, { steps: 12 });
      assert.notEqual((await page.evaluate(([x, y]) => document.elementFromPoint(x, y).closest('a')?.textContent ?? null, [pauseX, pauseY])), 'Features', 'paused outside the trigger');
      await settle();
      assert.equal(await state(), 'open', `menu stays open on the way to ${name}`);
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await settle();
      assert.equal(await state(), 'open', `menu stays open over ${name}`);
    }

    await hoverTrigger();
    const sideways = await center(nav.getByRole('link', { name: 'Changelog', exact: true }));
    await page.mouse.move(sideways.x, sideways.y, { steps: 12 });
    await settle();
    assert.equal(await state(), 'closed', 'moving sideways to another nav link closes the menu');

    await hoverTrigger();
    await trigger.click();
    await page.waitForTimeout(300);
    const { pathname, hash } = new URL(page.url());
    assert.equal(pathname + hash, '/features/environments', 'clicking Features does not navigate');
    assert.equal(await state(), 'open', 'clicking Features keeps the menu open');

    await page.keyboard.press('Escape');
    assert.equal(await state(), 'closed', 'Escape closes the menu');

    await page.mouse.move(from.x, 600);
    await page.evaluate(() => document.activeElement.blur()); // the click left focus on Features
    await trigger.focus();
    assert.equal(await state(), 'open', 'focus opens the menu');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), '/features/tasks-and-lists', 'Tab moves into the menu');
    await page.mouse.move(from.x + 300, 600, { steps: 5 });
    await settle();
    assert.equal(await state(), 'open', 'a mouse move does not close the menu under keyboard focus');

    await menu.getByRole('link', { name: 'Pull requests' }).click();
    await page.waitForURL('**/features/pull-requests');
    assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);
    assert.equal(await state(), 'closed', 'the menu is closed on the page it opened');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
