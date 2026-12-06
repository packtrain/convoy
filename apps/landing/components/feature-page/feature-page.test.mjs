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

test('Plans and artifacts page: artifacts, then adding them, commenting, sending to an agent and the CLI', { skip: !built && 'build with LANDING_FEATURE_PAGES=1' }, async () => {
  const browser = await launchChromium();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    await serve(page);
    await page.goto('https://convoy.localhost/features/plans-and-artifacts');
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Keep artifacts on the task, where agents can find them');
    assert.equal(await page.locator('main img').count(), 0, 'mocks are drawn in code');
    for (const mock of await page.locator('main [aria-hidden="true"][inert]').all()) assert.equal(await mock.getByRole('button').count(), 0);
    assert.equal(await page.locator('main [aria-hidden="true"][inert]').count(), 4, 'two ways to add, the comment stage and the send stage');
    const sections = page.locator('main section:not(section section)');
    const titles = await sections.evaluateAll(all => all.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles.slice(0, 5), ['Keep plans and reports on the task', 'Add an artifact from the task or the terminal', 'Comment on any passage', 'Send your comments to an agent', 'Agents can do everything you can'], 'artifacts, adding, commenting, sending, then the CLI');
    assert.equal(await page.getByText('Handoff note', { exact: true }).count(), 0, 'no user-defined document is sold as a feature');
    assert.equal(await page.getByText(/Detached/).count(), 0, 'detached comments are an implementation detail');
    assert.equal(await page.getByText(/# comment id/).count(), 0, 'the seeded message is an implementation detail');
    assert.equal(await page.getByText('Comments move with it', { exact: true }).count(), 0, 'Details list no behaviour that could not be otherwise');

    const tabs = page.getByRole('tablist').getByRole('tab');
    assert.deepEqual(await tabs.allInnerTexts().then(texts => texts.map(text => text.split('\n')[0])), ['MARKDOWN', 'HTML']);
    const panel = page.getByRole('tabpanel');
    assert.equal(await panel.locator('article h4').innerText(), 'Webhook delivery retries');
    for (let i = 0; i < 50 && await tabs.nth(1).getAttribute('aria-selected') !== 'true'; i++) { await tabs.nth(1).click(); await page.waitForTimeout(100); }
    assert.equal(await panel.locator('article h4').innerText(), 'Retry test report');
    assert.equal(await panel.locator('header svg.lucide-message-square-text').count(), 0, 'HTML artifacts have no comments toggle');
    assert.ok(await panel.getByText('Delay before each retry').isVisible(), 'the HTML page draws its own chart');
    const frame = await panel.locator('article').evaluate(el => getComputedStyle(el).backgroundColor);
    assert.notEqual(frame, 'rgb(250, 250, 250)', 'the HTML page is dark');

    const add = sections.nth(1);
    assert.ok(await add.getByText('convoy tasks artifacts create', { exact: false }).count() > 0, 'an agent saves an artifact with the CLI');
    assert.equal(await add.getByText('Drop files to attach', { exact: true }).count(), 1, 'the drop crop shows the drop state of the task');
    const comment = sections.nth(2);
    assert.equal(await comment.getByText('Comment', { exact: true }).count(), 1, 'selecting text shows the Comment button');
    assert.equal(await comment.getByText('Task threads', { exact: true }).count(), 0, 'the comment stage has no Send menu');
    for (const name of ['Alex Morgan', 'Priya Shah', 'Sam Rivera']) assert.ok(await comment.getByText(name, { exact: true }).count() > 0, `the rail holds ${name}'s comment`);
    const send = sections.nth(3);
    assert.equal(await send.getByText('Task threads', { exact: true }).count(), 1, 'the send stage opens Send on the task threads');
    const menu = await send.getByText('Task threads', { exact: true }).evaluate(el => el.parentElement.getBoundingClientRect().toJSON());
    const sendButton = await send.locator('svg.lucide-send').boundingBox();
    assert.ok(menu.top >= sendButton.y + sendButton.height && menu.right >= sendButton.x + sendButton.width, 'the menu drops from under the Send button, as in the product');
    const cli = sections.nth(4);
    for (const command of ['create', 'replace', 'move', 'resolve']) assert.ok(await cli.getByText(new RegExp(`^\\s+${command}\\s`)).count() > 0, `the CLI lists ${command}`);

    assert.equal(await page.getByRole('link', { name: 'Comments, attachments, and artifacts' }).getAttribute('href'), 'https://docs.convoy.build/docs/using#comments-attachments-and-artifacts');
    const more = page.getByRole('navigation', { name: 'More features' }).getByRole('link');
    assert.deepEqual(await more.evaluateAll(links => links.map(link => link.getAttribute('href'))), ['/features/tasks-and-lists', '/features/agent-threads']);

    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'mocks crop inside the page at 390px');
    const destination = await send.getByText('Plan retry handling').boundingBox();
    const caption = await send.getByRole('heading', { name: 'Pick the thread that wrote the plan' }).boundingBox();
    assert.ok(destination.x + destination.width <= 390 && destination.y + destination.height < caption.y, 'the task thread sits in frame above the stage caption');
    assert.ok(await comment.getByText('Comment', { exact: true }).isVisible(), 'a phone still shows the Comment button');
    assert.ok(await panel.locator('article h4').isVisible(), 'a phone shows the open artifact, not the task details');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Agent threads page: overview, the CLIs, three steps, steering, usage limits, fork and handoff, sharing and the CLI', { skip: !built && 'build with LANDING_FEATURE_PAGES=1' }, async () => {
  const browser = await launchChromium();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    await serve(page);
    await page.goto('https://convoy.localhost/features/agent-threads');
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Run Claude Code, Codex and others from your browser');
    assert.equal(await page.locator('main img').count(), 0, 'mocks are drawn in code');
    assert.equal(await page.locator('main [aria-hidden="true"][inert]').count(), 13, 'the hero phone, three stages and nine caption cells');
    const sections = page.locator('main section:not(section section)');
    const titles = await sections.evaluateAll(all => all.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles.slice(0, 8), ['See every command and every diff', 'Pick the right agent for each job', 'Start a thread in three steps', 'Steer the agent while it works', 'Keep threads moving while you\'re away', 'Try another approach without starting over', 'Let your team watch the run live', 'Start threads from any shell']);

    assert.equal(await page.getByRole('tablist').count(), 0, 'one picker, no runtime tabs');
    const runtimes = sections.nth(1);
    const wall = runtimes.locator('[data-cli-wall]');
    assert.deepEqual(await wall.locator(':scope > div').allInnerTexts(), ['Claude Code', 'Codex', 'opencode', 'Cursor', 'Antigravity'], 'the logo wall lists the supported CLIs');
    assert.equal(await wall.getAttribute('aria-hidden'), 'true', 'the wall is decorative');
    assert.equal(await wall.locator(':is(a, button)').count(), 0, 'the wall is static');
    const runtimeMock = runtimes.locator('xpath=./div/div[2]');
    assert.equal(await runtimeMock.locator('[data-cli-wall], [data-clis]').count(), 0, 'the wall sits under the body, not in the mock');
    const [wallBox, columnBox] = await Promise.all([wall.boundingBox(), runtimes.locator('xpath=./div/div[1]').boundingBox()]);
    assert.ok(Math.abs(wallBox.y + wallBox.height - (columnBox.y + columnBox.height)) <= 1 && Math.abs(wallBox.width - columnBox.width) <= 1, 'at 1440 the wall fills the copy column to its bottom, edge to edge');
    const rows = await wall.locator(':scope > div').evaluateAll(all => all.map(cell => Math.round(cell.getBoundingClientRect().height)));
    assert.ok(Math.max(...rows) - Math.min(...rows) <= 1, `the rows share the height evenly (${rows})`);
    assert.ok(await runtimes.getByText('Ultra', { exact: true }).count() > 0, 'the picker shows Codex with its efforts');

    const steps = sections.nth(2);
    assert.equal(await steps.locator(':scope > div').first().getByText('convoy connect', { exact: true }).count(), 0, 'the head has no step in it');
    assert.deepEqual(await steps.locator('h3').allInnerTexts(), ['Connect your machine', 'Choose where it works', 'Attach a task and send'], 'the markers carry the numbers, not the titles');
    assert.deepEqual(await steps.locator('[data-step]').allInnerTexts(), ['1', '2', '3'], 'each step has its marker');
    const stepCells = steps.locator(':scope > div').nth(1).locator(':scope > div');
    const cellBoxes = await stepCells.evaluateAll(all => all.map(cell => cell.getBoundingClientRect().width));
    assert.ok(Math.abs(cellBoxes[0] - cellBoxes[1]) <= 1 && Math.abs(cellBoxes[2] / cellBoxes[0] - 5 / 3) < 0.02, `the cells run 3 : 3 : 5 (${cellBoxes.map(Math.round)})`);
    const line = (locator, edge) => locator.evaluateAll((all, edge) => all.map(el => Math.round(el.getBoundingClientRect()[edge])), edge);
    const bottoms = await line(stepCells.locator('[inert] > *'), 'bottom');
    assert.equal(new Set(bottoms).size, 1, `every mock sits on one stage line (${bottoms})`);
    assert.equal(new Set(await line(steps.locator('h3'), 'top')).size, 1, 'the captions start on one line');
    const terminal = await stepCells.first().locator('[inert]').evaluate(stage => { const box = stage.firstElementChild.getBoundingClientRect(), style = getComputedStyle(stage); return stage.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - box.width; });
    assert.ok(Math.abs(terminal) <= 1, `the terminal spans its cell (${terminal}px short)`);
    for (const label of ['Local Dev', 'From main', 'Workflow']) assert.ok(await steps.getByText(label, { exact: true }).isVisible(), `the composer toolbar keeps ${label}`);
    assert.equal(await steps.locator('[data-step-rule]').count(), 3, 'a rule runs from marker to marker');
    const wrapped = await steps.locator('code:not(:has(span))').evaluateAll(all => all.filter(code => code.getBoundingClientRect().height > parseFloat(getComputedStyle(code).lineHeight) * 1.5).map(code => code.textContent));
    assert.deepEqual(wrapped, [], 'no terminal line wraps in its step');
    const terminalFits = () => steps.locator('code').evaluateAll(all => all.filter(code => code.scrollWidth > code.clientWidth || code.getBoundingClientRect().right > code.parentElement.parentElement.getBoundingClientRect().right).map(code => code.textContent));
    assert.deepEqual(await terminalFits(), [], 'every terminal line fits its step; the CLI list breaks between CLIs');
    const cliLines = await steps.locator('code', { hasText: '[CLIs]' }).locator('span').evaluateAll(all => all.map(span => span.getClientRects().length));
    assert.ok(cliLines.length > 1 && cliLines.every(n => n === 1), `no CLI name breaks in two (${cliLines})`);

    const steer = sections.nth(3);
    assert.equal(await steer.getByText('Steer', { exact: true }).count(), 1, 'the steering stage shows Steer on a queued message');
    assert.equal(await steer.locator('[aria-label="Stop"]').count(), 1, 'a streaming run with an empty input shows Stop');
    assert.equal(await steer.locator('[aria-label="Send message"]').count(), 0);
    const gap = await steer.locator('[data-fit]').evaluate(mock => { const frame = mock.parentElement; return frame.parentElement.getBoundingClientRect().bottom - frame.getBoundingClientRect().bottom; });
    assert.ok(gap <= 64, `the steering stage ends under its composer (${gap}px)`);

    const away = sections.nth(4);
    for (const text of ['Usage limit', 'Continue where you stopped.']) assert.equal(await away.getByText(text, { exact: true }).count(), 1, `the queue shows ${text}`);
    assert.equal(await away.getByText('Send now', { exact: true }).count(), 2, 'a usage-limit row and an agent-scheduled row');
    const awayGap = await away.locator('xpath=./div/div[2]').evaluate(column => column.getBoundingClientRect().right - column.firstElementChild.getBoundingClientRect().right);
    assert.ok(awayGap <= 32, `the queue mock fills its column (${awayGap}px to spare)`);

    const fork = sections.nth(5);
    assert.deepEqual(await fork.locator('[data-focused]').allInnerTexts(), ['Handoff from here', 'In a new thread'], 'the left cell opens the Handoff submenu');
    assert.equal(await fork.getByText('Forked from', { exact: false }).count(), 1, 'the right cell is the forked thread, under its divider');
    assert.deepEqual(await fork.locator('h3').allInnerTexts(), ['Plan in Claude Code, build in Codex', 'Fork with the memory intact'], 'each caption sits under its mock');
    assert.equal(await fork.getByRole('link', { name: 'Multi-agent work' }).getAttribute('href'), '/features/multi-agent-work');

    const share = sections.nth(6);
    assert.equal(await share.getByText('Read-only', { exact: true }).count(), 1, 'the teammate reads Read-only');
    assert.equal(await share.getByText('Share with project team', { exact: true }).count(), 1, 'the owner shares from the thread menu');
    for (const tab of await share.locator('[data-group-tab]').all()) assert.ok((await tab.boundingBox()).height <= 56, 'a group tab is one line');

    for (const command of ['create', 'send', 'messages', 'attach-task', 'unschedule', 'unwatch-pr']) assert.equal(await sections.nth(7).getByText(command, { exact: true }).count(), 1, `the CLI lists ${command}`);
    assert.equal(await page.getByText('Run command').count(), 0, 'a shell call is titled by its command');
    assert.ok(await sections.nth(0).getByText('pnpm typecheck', { exact: true }).count() > 0, 'the stage shows the commands the reply ran');
    assert.ok(await sections.nth(0).getByText('retry-backoff', { exact: true }).count() > 0, 'the thread runs in the worktree step 2 created');

    assert.equal(await page.getByRole('link', { name: 'AI threads' }).getAttribute('href'), 'https://docs.convoy.build/docs/using/ai-threads');
    const more = page.getByRole('navigation', { name: 'More features' }).getByRole('link');
    assert.deepEqual(await more.evaluateAll(links => links.map(link => link.getAttribute('href'))), ['/features/plans-and-artifacts', '/features/environments']);

    await page.setViewportSize({ width: 1024, height: 900 });
    assert.deepEqual(await terminalFits(), [], 'at 1024 the terminal still fits its step');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'mocks crop inside the page at 390px');
    const steerButton = await steer.getByText('Steer', { exact: true }).boundingBox();
    assert.ok(steerButton.x + steerButton.width <= 390, 'Steer stays in frame on a phone');
    assert.ok(await steps.getByText('New worktree', { exact: true }).first().isVisible(), 'a phone still shows New worktree');
    assert.equal(await steps.locator('[data-step-rule]').evaluateAll(all => all.filter(rule => rule.getBoundingClientRect().width > 0).length), 0, 'a phone stacks the steps with no rule');
    assert.deepEqual(await steps.locator('[data-step]').evaluateAll(all => all.map(m => m.getBoundingClientRect().width > 0)), [true, true, true], 'a phone keeps the markers');
    const phoneWall = await wall.boundingBox(), phonePicker = await runtimeMock.boundingBox();
    assert.ok(phoneWall.height <= 200 && phoneWall.y + phoneWall.height <= phonePicker.y, `a phone shows a compact wall above the picker (${phoneWall.height}px)`);
    for (const [name, item] of [['the runtime list', runtimes.locator('[data-top]')], ['the model list', runtimes.getByText('GPT-5.6 Terra', { exact: true })]]) {
      const box = await item.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 390, `the phone picker keeps ${name} in frame`);
    }
    assert.equal(await sections.nth(7).getByText('Delete a scheduled message before it is sent').isVisible(), false, 'a phone lists command names only');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
