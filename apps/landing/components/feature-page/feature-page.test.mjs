import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { launchChromium } from '../../lib/browser.mjs';

// Run after `LANDING_FEATURE_PAGES=1 pnpm build`. features-menu.test.mjs covers the header menu on a stub page; this covers a finished page.
const root = fileURLToPath(new URL('../../', import.meta.url));
const built = existsSync(`${root}.next/server/app/features/tasks-and-lists.html`);

const serve = page => page.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.searchParams.has('_rsc')) return route.abort();
  const path = url.pathname;
  const file = path.startsWith('/_next/static/') ? `${root}.next/static/${path.slice(14)}`
    : path.includes('.') ? `${root}public${path}`
    : `${root}.next/server/app${path}.html`;
  try {
    const contentType = file.endsWith('.html') ? 'text/html' : file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'application/javascript' : file.endsWith('.woff2') ? 'font/woff2' : 'image/svg+xml';
    await route.fulfill({ body: await readFile(file), contentType });
  } catch { await route.abort(); }
});

test('Tasks and lists page: tabs switch the view, mocks stay decorative, the close links out, phones never scroll sideways', { skip: !built && 'build with LANDING_FEATURE_PAGES=1' }, async () => {
  const browser = await launchChromium();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    await serve(page);
    await page.goto('https://convoy.localhost/features/tasks-and-lists');
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Plan the work. Hand it to an agent.');
    assert.equal(await page.locator('main img').count(), 0, 'mocks are drawn in code');
    assert.ok(await page.locator('main kbd', { hasText: 'Tab' }).count() > 0, 'keys show as keycaps');

    // Stage and caption-cell mocks are illustration only.
    for (const mock of await page.locator('main [aria-hidden="true"][inert]').all()) assert.equal(await mock.getByRole('button').count(), 0);
    assert.ok(await page.locator('main [aria-hidden="true"][inert]').count() >= 6, 'two stages and four caption cells');

    const tabs = page.getByRole('tablist').getByRole('tab');
    assert.deepEqual(await tabs.allInnerTexts().then(texts => texts.map(text => text.split('\n')[0])), ['TABLE', 'BOARD BY STATUS', 'BOARD BY ASSIGNEE', 'BOARD BY PRIORITY']);
    const panel = page.getByRole('tabpanel');
    assert.equal(await panel.count(), 1, 'only the selected panel is shown');
    assert.equal(await panel.locator('[data-project-view]').getAttribute('data-project-view'), 'table');
    // Retry until hydrated: the server HTML already shows the Table.
    for (let i = 0; i < 50 && await tabs.nth(3).getAttribute('aria-selected') !== 'true'; i++) { await tabs.nth(3).click(); await page.waitForTimeout(100); }
    assert.deepEqual(await panel.locator('section section h3').allInnerTexts(), ['Critical', 'High', 'Medium', 'Low', 'None']);
    await page.keyboard.press('ArrowUp');
    assert.equal(await tabs.nth(2).getAttribute('aria-selected'), 'true', 'arrow keys move between tabs');
    assert.equal(await panel.locator('section section h3').first().innerText(), 'No assignee');

    assert.equal(await page.getByRole('link', { name: 'Working with projects and tasks' }).getAttribute('href'), 'https://docs.convoy.build/docs/using');
    const more = page.getByRole('navigation', { name: 'More features' }).getByRole('link');
    assert.deepEqual(await more.evaluateAll(links => links.map(link => link.getAttribute('href'))), ['/features/plans-and-artifacts', '/features/agent-threads']);
    assert.equal(await page.locator('main').getByRole('link', { name: 'Agent threads', exact: true }).getAttribute('href'), '/features/agent-threads');

    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'mocks crop inside the page at 390px');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
