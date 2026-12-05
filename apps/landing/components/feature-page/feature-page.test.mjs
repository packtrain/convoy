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

test('Tasks and lists page: agents lead, tabs switch the Board, mocks stay decorative, the close links out, phones never scroll sideways', { skip: !built && 'build with LANDING_FEATURE_PAGES=1' }, async () => {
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
    assert.equal(await page.locator('main [aria-hidden="true"][inert]').count(), 9, 'the hero crop, three stages and five caption cells');
    const titles = await page.locator('main section:not(section section)').evaluateAll(sections => sections.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles.slice(0, 2), ['Keep agent work organized', 'Agents do the work, people own it'], 'the agent sections come first');
    assert.equal(await page.locator('main').getByText('Start agent thread', { exact: true }).count(), 1, 'the first stage is the delegation composer');
    assert.deepEqual(titles.slice(5, 7), ['One tracker for you and your agents', 'Plan at typing speed'], 'the CLI and MCP section follows Views, before Keyboard');
    assert.equal(await page.locator('main section:not(section section)', { hasText: 'Keep new requests out of the plan' }).locator('aside', { hasText: 'Milestone 3' }).count(), 1, 'the Lists stage shows the project sidebar with its Lists');
    assert.ok(await page.locator('main section:not(section section)', { hasText: 'One tracker for you and your agents' }).getByText('convoy tasks move-to-list').count() > 0, 'the CLI section shows a session');

    const tabs = page.getByRole('tablist').getByRole('tab');
    assert.deepEqual(await tabs.allInnerTexts().then(texts => texts.map(text => text.split('\n')[0])), ['BOARD BY ASSIGNEE', 'BOARD BY OWNER']);
    const panel = page.getByRole('tabpanel');
    assert.equal(await panel.count(), 1, 'only the selected panel is shown');
    assert.equal(await panel.locator('[data-project-view]').getAttribute('data-project-view'), 'board');
    assert.deepEqual(await panel.locator('section section h3').allInnerTexts(), ['No assignee', 'Docs Writer', 'Implementer', 'Planner', 'Reviewer', 'Alex Morgan', 'Maya Chen', 'Priya Shah', 'Sam Rivera'], 'agent columns come before people');
    const cards = name => panel.locator(`[data-column="${name}"] > button`).count();
    assert.deepEqual([await cards('Implementer'), await cards('Planner'), await cards('Reviewer')], [3, 2, 2], 'the columns in view hold more than one card');
    // Retry until hydrated: the server HTML already shows the first tab.
    for (let i = 0; i < 50 && await tabs.nth(1).getAttribute('aria-selected') !== 'true'; i++) { await tabs.nth(1).click(); await page.waitForTimeout(100); }
    assert.deepEqual(await panel.locator('section section h3').allInnerTexts(), ['No owner', 'Alex Morgan', 'Maya Chen', 'Priya Shah', 'Sam Rivera'], 'the owner Board has no agent columns');
    await page.keyboard.press('ArrowUp');
    assert.equal(await tabs.nth(0).getAttribute('aria-selected'), 'true', 'arrow keys move between tabs');
    assert.equal(await panel.locator('section section h3').first().innerText(), 'No assignee');

    assert.equal(await page.getByRole('link', { name: 'Working with projects and tasks' }).getAttribute('href'), 'https://docs.convoy.build/docs/using');
    assert.equal(await page.getByRole('link', { name: 'Install and connect' }).getAttribute('href'), 'https://docs.convoy.build/docs/cli');
    const more = page.getByRole('navigation', { name: 'More features' }).getByRole('link');
    assert.deepEqual(await more.evaluateAll(links => links.map(link => link.getAttribute('href'))), ['/features/plans-and-artifacts', '/features/agent-threads']);
    assert.equal(await page.locator('main').getByRole('link', { name: 'Agent threads', exact: true }).getAttribute('href'), '/features/agent-threads');

    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'mocks crop inside the page at 390px');
    // A phone gets the narrow layout at full size: the row a caption names stays in frame, above the caption.
    const reviewer = await page.locator('main table').last().locator('tr', { hasText: 'NS-152' }).getByLabel('Reviewer', { exact: true }).boundingBox();
    const caption = await page.getByRole('heading', { name: 'A subtask with its own agent' }).boundingBox();
    assert.ok(reviewer.x + reviewer.width <= 390 && reviewer.y + reviewer.height < caption.y, 'the Sections stage shows the Reviewer subtask above its caption');
    const row = page.locator('main [inert]').first();
    assert.ok(await row.getByLabel('Implementer', { exact: true }).first().evaluate(el => el.getBoundingClientRect().right <= 390 && getComputedStyle(el).fontSize === '10px'), 'the hero crop keeps the agent avatar in frame at full size');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
