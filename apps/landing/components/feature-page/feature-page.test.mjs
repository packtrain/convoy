import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { launchChromium } from '../../lib/browser.mjs';

// Run after `pnpm build`. features-menu.test.mjs covers the header menu; this covers each page.
const root = fileURLToPath(new URL('../../', import.meta.url));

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

test('Tasks and lists page: agents lead, tabs switch the Board, mocks stay decorative, the close links out, phones never scroll sideways', async () => {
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

test('Plans and artifacts page: artifacts, then adding them, commenting, sending to an agent and the CLI', async () => {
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

test('Agent threads page: overview, the CLIs, three steps, steering, annotations, usage limits, fork and handoff, sharing and the CLI', async () => {
  const browser = await launchChromium();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    await serve(page);
    await page.goto('https://convoy.localhost/features/agent-threads');
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Run Claude Code, Codex and others from your browser');
    assert.equal(await page.locator('main img').count(), 0, 'mocks are drawn in code');
    assert.equal(await page.locator('main [aria-hidden="true"][inert]').count(), 17, 'the hero phone, four stages and twelve caption cells');
    const sections = page.locator('main section:not(section section)');
    const titles = await sections.evaluateAll(all => all.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles.slice(0, 9), ['See every command and every diff', 'Pick the right agent for each job', 'Start a thread in three steps', 'Steer the agent while it works', 'Mark up the agent\'s screenshot', 'Keep threads moving while you\'re away', 'Try another approach without starting over', 'Let your team watch the run live', 'Start threads from any shell']);

    assert.equal(await page.getByRole('tablist').count(), 0, 'one picker, no runtime tabs');
    const runtimes = sections.nth(1);
    const wall = runtimes.locator('[data-cli-wall]');
    assert.deepEqual(await wall.locator(':scope > div').allInnerTexts(), ['Claude Code', 'Codex', 'opencode', 'Cursor', 'Antigravity', 'GitHub Copilot'], 'the logo wall lists the supported CLIs');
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
    for (const label of ['Local Dev', 'From main']) assert.ok(await steps.getByText(label, { exact: true }).isVisible(), `the composer toolbar keeps ${label}`);
    assert.ok(await steps.locator('[aria-label="Workflow: none"]').isVisible(), 'the composer toolbar keeps the Workflow icon');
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

    const away = sections.nth(5);
    for (const text of ['Usage limit', 'Continue where you stopped.']) assert.equal(await away.getByText(text, { exact: true }).count(), 1, `the queue shows ${text}`);
    assert.equal(await away.getByText('Send now', { exact: true }).count(), 2, 'a usage-limit row and an agent-scheduled row');
    const awayGap = await away.locator('xpath=./div/div[2]').evaluate(column => column.getBoundingClientRect().right - column.firstElementChild.getBoundingClientRect().right);
    assert.ok(awayGap <= 32, `the queue mock fills its column (${awayGap}px to spare)`);

    const fork = sections.nth(6);
    assert.deepEqual(await fork.locator('[data-focused]').allInnerTexts(), ['Handoff from here', 'In a new thread'], 'the left cell opens the Handoff submenu');
    assert.equal(await fork.getByText('Forked from Implement retries', { exact: true }).count(), 1, 'the right cell is the forked thread, under its divider');
    assert.deepEqual(await fork.locator('h3').allInnerTexts(), ['Plan in Claude Code, build in Codex', 'Fork with the memory intact', 'Put the other attempt away'], 'each caption sits under its mock');
    assert.equal(await fork.locator('[data-step]').count(), 0, 'three parallel facts, not numbered steps');
    const dropped = fork.getByText('Forked from: Implement retries', { exact: true });
    assert.equal(await dropped.evaluate(el => [getComputedStyle(el).textDecorationLine, el.closest('[data-done-menu]') !== null].join()), 'line-through,true', 'the dropped fork sits struck in the Done menu');
    assert.equal(await fork.locator('[aria-label="Done threads"]').count(), 1, 'under the strip\'s Done button');
    const doneInFrame = () => fork.locator('[data-done-menu]').evaluate(menu => { const frame = menu.closest('[inert]').getBoundingClientRect(), box = menu.getBoundingClientRect(); return box.left >= frame.left && box.right <= frame.right; });
    assert.ok(await doneInFrame(), 'the Done menu sits inside its cell');
    const overflow = () => fork.locator(':scope > div').nth(1).locator(':scope > div').evaluateAll(cells => cells.flatMap(cell => [...cell.querySelectorAll('[inert] > *, h3 + p')].filter(el => el.getBoundingClientRect().right > cell.getBoundingClientRect().right + 0.5).map(el => el.textContent.slice(0, 24))));
    assert.deepEqual(await overflow(), [], 'each mock and caption stays in its column');
    assert.equal(await fork.getByRole('link', { name: 'Multi-agent work' }).getAttribute('href'), '/features/multi-agent-work');

    const share = sections.nth(7);
    assert.equal(await share.getByText('Read-only', { exact: true }).count(), 1, 'the teammate reads Read-only');
    assert.equal(await share.getByText('Share with project team', { exact: true }).count(), 1, 'the owner shares from the thread menu');
    for (const tab of await share.locator('[data-group-tab]').all()) assert.ok((await tab.boundingBox()).height <= 56, 'a group tab is one line');

    for (const command of ['create', 'send', 'messages', 'attach-task', 'unschedule', 'unwatch-pr']) assert.equal(await sections.nth(8).getByText(command, { exact: true }).count(), 1, `the CLI lists ${command}`);
    assert.equal(await page.getByText('Run command').count(), 0, 'a shell call is titled by its command');
    assert.ok(await sections.nth(0).getByText('pnpm typecheck', { exact: true }).count() > 0, 'the stage shows the commands the reply ran');
    assert.ok(await sections.nth(0).getByText('retry-backoff', { exact: true }).count() > 0, 'the thread runs in the worktree step 2 created');

    assert.equal(await page.getByRole('link', { name: 'AI threads' }).getAttribute('href'), 'https://docs.convoy.build/docs/using/ai-threads');
    const more = page.getByRole('navigation', { name: 'More features' }).getByRole('link');
    assert.deepEqual(await more.evaluateAll(links => links.map(link => link.getAttribute('href'))), ['/features/plans-and-artifacts', '/features/environments']);

    await page.setViewportSize({ width: 1024, height: 900 });
    assert.deepEqual(await terminalFits(), [], 'at 1024 the terminal still fits its step');
    assert.deepEqual(await overflow(), [], 'and at 1024, beside its caption');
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
    assert.equal(await sections.nth(8).getByText('Delete a scheduled message before it is sent').isVisible(), false, 'a phone lists command names only');
    assert.ok(await doneInFrame(), 'a phone keeps the Done menu in frame');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Environments page: overview, first use, three steps, checkouts, changes, modes, use cases, team environments soon and the CLI', async () => {
  const browser = await launchChromium();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    await serve(page);
    await page.goto('https://convoy.localhost/features/environments');
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Run agents on any machine you control');
    assert.equal(await page.locator('main img').count(), 0, 'mocks are drawn in code');
    for (const mock of await page.locator('main [aria-hidden="true"][inert]').all()) assert.equal(await mock.getByRole('button').count(), 0);
    assert.equal(await page.locator('main [aria-hidden="true"][inert]').count(), 17, 'the hero crop, the changes and CLI stages, five splits, three steps, the history cell, four use cases and the CLI cell');
    assert.equal(await page.getByRole('heading', { name: 'Set up Northstar on dev-box' }).count(), 0, 'the popup title stays out of the outline');

    const sections = page.locator('main section:not(section section):not([aria-labelledby])');
    const titles = await sections.evaluateAll(all => all.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles, ['Choose where each agent runs', 'Enroll once, use it in every project', 'Put a machine to work', 'See what every machine is working on', 'Review a remote branch from your browser', 'Keep each project in its own sandbox', 'Match the machine to the job', 'Share one machine with the whole team', 'Manage every machine from one terminal']);
    assert.equal(await page.getByText('Overview', { exact: true }).count(), 0, 'no visible part dividers');

    const stage = sections.nth(0);
    const box = locator => locator.boundingBox();
    const [heading, mock, card] = await Promise.all([box(stage.locator('h2')), box(stage.locator('[inert]')), box(stage.getByText('Connected 20 minutes ago', { exact: true }))]);
    assert.ok(heading.x + heading.width <= mock.x && heading.y < mock.y + mock.height, 'at 1440 the copy sits left of the menu stage, in its row');
    assert.ok(card.x + card.width <= mock.x + mock.width, 'the hover card is in frame');
    const [firstUse, popup] = await Promise.all([box(sections.nth(1).locator('h2')), box(sections.nth(1).getByText('Set up Northstar on dev-box', { exact: true }))]);
    assert.ok(firstUse.x >= popup.x + popup.width, 'first use flips its copy to the right');
    for (const name of ['MacBook Pro', 'dev-box', 'sandbox', 'ci-vm']) assert.ok(await stage.getByText(name, { exact: true }).count() > 0, `the menu lists ${name}`);
    assert.equal(await stage.getByText('Set up', { exact: true }).count(), 2, 'the laptop and the VM are not set up in this project');
    assert.deepEqual(await stage.locator('[data-key]').allInnerTexts(), ['ns', 'northstar-ns'], 'a second machine in one project gets the org-prefixed key');
    assert.equal(await stage.getByText('/workspace/northstar-ns', { exact: true }).count(), 1, 'a managed container keeps projects under /workspace');
    assert.equal(await sections.nth(1).getByText('Set up Northstar on dev-box', { exact: true }).count(), 1, 'the first-use popup');
    assert.equal(await sections.nth(2).locator('[data-step]').count(), 3, 'three numbered steps');
    assert.ok(await sections.nth(2).getByText('convoy environment enroll', { exact: true }).count() > 0, 'step 1 enrolls');
    // Checkouts: dev-box expanded to its repo and three worktrees, the hover card on the open one.
    const checkouts = sections.nth(3);
    assert.equal(await checkouts.getByText('Connected CLIs', { exact: true }).count(), 1, 'the threads sidebar section');
    for (const name of ['dev-box', 'sandbox', 'dedupe-keys', 'filter-urls', 'retry-backoff']) assert.ok(await checkouts.getByText(name, { exact: true }).count() > 0, `the sidebar lists ${name}`);
    assert.equal(await checkouts.getByText('/home/maya/convoy/ns-worktrees/retry-backoff', { exact: true }).count(), 1, 'the hover card shows the worktree path');
    assert.equal(await checkouts.getByText('Worktree of', { exact: true }).count(), 1, 'the hover card names the parent checkout');
    const [checkoutsCopy, sidebar] = await Promise.all([box(checkouts.locator('h2')), box(checkouts.locator('[inert]'))]);
    assert.ok(checkoutsCopy.x + checkoutsCopy.width <= sidebar.x, 'at 1440 the copy sits left of the sidebar');
    // Changes: the worktree's diff with its scope switch and file tree, then its history as a graph.
    const changes = sections.nth(4);
    for (const text of ['Changes', 'History', 'Uncommitted', 'vs main', 'Revert all', 'Files', 'convex/webhooks/retry.ts']) assert.ok(await changes.getByText(text, { exact: true }).count() > 0, `the changes view shows ${text}`);
    assert.ok(await changes.locator('svg[data-graph]').count() > 0, 'the history cell draws the commit graph');
    assert.ok(await changes.getByText('fix: cap retries at five attempts', { exact: true }).count() > 0, 'HEAD is the last commit on retry-backoff');
    assert.equal(await sections.nth(5).getByText('Project separation', { exact: true }).count(), 1, 'the modes mock is the TUI choice');
    assert.equal(await sections.nth(6).locator('h3').count(), 4, 'four use cases');
    assert.ok(await sections.nth(6).getByText('--deployment', { exact: false }).count() > 0, 'a strict container allows the backend');
    assert.equal(await sections.nth(6).getByText('Environment maya-mbp/review enrolled. Find it in Settings → Environments.', { exact: true }).count(), 1, 'enroll prints the server name');
    assert.equal(await sections.nth(6).getByText('Existing folder', { exact: true }).count(), 0);
    assert.ok(await sections.nth(2).getByText('New worktree', { exact: true }).isVisible(), 'step 3 names the new worktree');
    assert.equal(await sections.nth(2).getByText('New worktree', { exact: true }).evaluate(label => getComputedStyle(label.parentElement).color), 'rgb(81, 162, 255)', 'a selected New worktree is text-info blue');
    assert.ok(await sections.nth(6).getByText('dedupe-keys', { exact: true }).count() > 0, 'a use case shows one worktree per agent');

    const soon = page.locator('main [data-soon]');
    assert.equal(await soon.count(), 1, 'one Coming soon tag');
    assert.equal(await sections.nth(7).locator('[data-soon]').count(), 1, 'on Team environments');
    // A diagram, not a screen: three teammates' threads wired to one isolated team machine, each on its own worktree.
    const team = sections.nth(7), diagram = team.locator('[aria-hidden="true"][inert]');
    assert.equal(await diagram.count(), 1, 'Team environments has one decorative diagram');
    for (const text of ['Maya Chen', 'Priya Shah', 'Sam Rivera', 'NS-142', 'NS-136', 'NS-134', 'build-01', 'Team environment', 'retry-backoff', 'url-filters', 'retry-metrics']) assert.ok(await diagram.getByText(text, { exact: true }).count() > 0, `the diagram shows ${text}`);
    assert.equal(await diagram.locator('[data-machine]').getByText(/^isolated$/i).count(), 1, 'the machine is isolated');
    const [sender, machine] = await Promise.all([box(diagram.getByText('Sam Rivera', { exact: true })), box(diagram.locator('[data-machine]'))]);
    assert.ok(sender.x + sender.width < machine.x, 'at 1440 the teammates sit left of the machine');

    const cli = sections.nth(8);
    assert.ok(await cli.getByText('dev-box / ssh', { exact: true }).count() > 0, 'the TUI reaches the dev box over SSH');
    assert.ok(await cli.getByText('Northstar (ns)', { exact: false }).count() > 0, 'a project row reads name (key)');
    for (const command of ['convoy environment enroll', 'convoy run --env <name>', 'convoy remote add <name> --host <destination>', 'convoy tui']) assert.equal(await cli.locator('dl').getByText(command, { exact: true }).count(), 1, `the CLI lists ${command}`);
    const hints = await cli.getByText('detach', { exact: false }).last().boundingBox(), frame = await cli.locator('[inert]').first().boundingBox();
    assert.ok(hints.y + hints.height <= frame.y + frame.height, 'the TUI fits its stage, hints included');

    assert.equal(await page.getByRole('link', { name: 'Isolation options' }).getAttribute('href'), 'https://docs.convoy.build/docs/cli/isolation-options');
    const more = page.getByRole('navigation', { name: 'More features' }).getByRole('link');
    assert.deepEqual(await more.evaluateAll(links => links.map(link => link.getAttribute('href'))), ['/features/agent-threads', '/features/agents-and-skills']);

    // Below 1280 the menu stage stacks under its copy, with every menu row in frame.
    const stacked = async width => {
      await page.setViewportSize({ width, height: 900 });
      const [heading, mock] = await Promise.all([box(stage.locator('h2')), box(stage.locator('[inert]'))]);
      assert.ok(heading.y + heading.height <= mock.y, `at ${width} the copy sits above the menu stage`);
      for (const row of await stage.getByText('Set up', { exact: true }).all()) {
        const end = await box(row);
        assert.ok(end.x + end.width <= Math.min(mock.x + mock.width, width) && end.y + end.height <= mock.y + mock.height, `at ${width} the Set up rows are in frame`);
      }
    };
    await stacked(1024);
    const card1024 = await box(stage.getByText('Connected 20 minutes ago', { exact: true })), mock1024 = await box(stage.locator('[inert]'));
    assert.ok(card1024.x + card1024.width <= mock1024.x + mock1024.width, 'at 1024 the hover card is in frame');
    const checkoutCard1024 = await box(checkouts.getByText('Worktree of', { exact: true }).locator('..'));
    assert.ok(checkoutCard1024.x + checkoutCard1024.width <= 1024, 'at 1024 the checkout card is in frame');
    await stacked(390);
    assert.equal(await stage.getByText('Connected 20 minutes ago', { exact: true }).isVisible(), false, 'a phone has no hover, so no hover card');

    await page.setViewportSize({ width: 1024, height: 900 });
    const steps = sections.nth(2);
    const clipped = await steps.locator('[inert]').evaluateAll(all => all.slice(0, 2).flatMap(mock => [...mock.querySelectorAll('b, span')]).filter(el => !el.children.length && el.scrollWidth > el.clientWidth).map(el => el.textContent));
    assert.deepEqual(clipped, [], 'at 1024 no name in steps 1 and 2 truncates');
    assert.ok(await steps.getByText('New worktree', { exact: true }).isVisible(), 'at 1024 step 3 still names the new worktree');
    const [sender1024, machine1024] = await Promise.all([box(diagram.getByText('Sam Rivera', { exact: true })), box(diagram.locator('[data-machine]'))]);
    assert.ok(sender1024.x + sender1024.width < machine1024.x, 'at 1024 the diagram still reads left to right');

    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'mocks crop inside the page at 390px');
    const [lastSender, phoneMachine] = await Promise.all([box(diagram.getByText('Sam Rivera', { exact: true })), box(diagram.locator('[data-machine]'))]);
    assert.ok(lastSender.y + lastSender.height < phoneMachine.y && phoneMachine.x + phoneMachine.width <= 390, 'at 390 the teammates stack above the machine, in frame');
    const run = await cli.getByText('Implement retries', { exact: false }).boundingBox();
    assert.ok(run && run.x >= 0 && run.x < 390, 'a phone shows the Runs list, not the sidebar');
    assert.equal(await checkouts.getByText('Worktree of', { exact: true }).isVisible(), false, 'a phone has no hover, so no checkout card');
    const phoneRow = await checkouts.getByText('retry-backoff', { exact: true }).first().boundingBox();
    assert.ok(phoneRow.x + phoneRow.width <= 390, 'at 390 the worktree rows are in frame');
    const phoneFile = await changes.getByText('retry.ts', { exact: true }).first().boundingBox();
    assert.ok(phoneFile && phoneFile.x + phoneFile.width <= 390, 'at 390 the diff header names the file in frame');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Agents and skills page: the shared playbook, three nouns, agents, memory and files, skills, prompts, templates and the CLI', async () => {
  const browser = await launchChromium();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    await serve(page);
    await page.goto('https://convoy.localhost/features/agents-and-skills');
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), "Write your team's instructions once, for every thread");
    assert.equal(await page.locator('main img').count(), 0, 'mocks are drawn in code');
    const mocks = page.locator('main [aria-hidden="true"][inert]');
    for (const mock of await mocks.all()) assert.equal(await mock.getByRole('button').count(), 0);
    assert.equal(await mocks.count(), 17, 'the hero, four stages, the editor and CLI splits, three nouns, two memory cells, two skill cells, the prompt editor and two template cells');

    // The hero crop's composer is a section too, so mocks are left out.
    const sections = page.locator('main section:not(section section):not([aria-labelledby]):not([inert] section)');
    const titles = await sections.evaluateAll(all => all.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles, ['Reach the whole playbook from any thread', 'Know when to use an agent, a skill or a prompt', 'Turn your review instructions into a Reviewer', 'Correct an agent once, not in every thread', 'Stop pasting long procedures into threads', 'Run a team of models from one command', 'Roll it out to every project', 'Script it, or let an agent do it']);
    const text = await page.locator('main').innerText();
    for (const word of ['Use cases', 'Best practices', 'Overview']) assert.ok(!text.includes(word), `no ${word} heading or label`);

    const hero = page.locator('main [inert]').first();
    assert.ok(await hero.getByText('Reviewer', { exact: true }).last().isVisible(), 'the hero menu lists Reviewer');
    assert.ok(await hero.locator('[data-agent-pill]').isVisible(), 'the hero composer has Reviewer picked');
    const stage = sections.nth(0);
    for (const [key, scope] of [['/webhook-triage', 'Organization'], ['/webhooks:test-plan', 'Project'], ['/review-webhooks', 'Skill']]) {
      assert.equal(await stage.getByText(key, { exact: true }).count(), 1, `the / menu lists ${key}`);
      assert.ok(await stage.getByText(scope, { exact: true }).count() > 0, `with a ${scope} badge`);
    }
    assert.equal(await stage.locator('h3').innerText(), 'One menu for the whole playbook', 'a stage caption explains the badges');

    const nouns = sections.nth(1);
    assert.equal(await nouns.locator('h3').count(), 3, 'three nouns');
    assert.equal(await nouns.locator('[data-step]').count(), 0, 'nouns are not numbered steps');
    const bottoms = await nouns.locator('[inert]').evaluateAll(all => all.map(mock => Math.round(mock.getBoundingClientRect().bottom)));
    assert.equal(new Set(bottoms).size, 1, 'the three nouns share one bottom line');
    assert.equal(await nouns.locator('[data-command]').count(), 1, 'the skill loads unnamed; only the prompt cell types a command');
    const nounText = await nouns.innerText();
    for (const jargon of ['410', 'signature', '429', 'parsing', 'delivery']) assert.ok(!nounText.includes(jargon), `the nouns read without domain knowledge: no ${jargon}`);
    const fragments = await nouns.locator('[inert]').evaluateAll(all => all.map(mock => mock.querySelector('div > div').children.length));
    assert.equal(fragments[0], 1, 'the agent cell is its composer only');
    assert.equal(fragments[2], 1, 'the prompt cell is its composer only');
    assert.equal(await nouns.getByText('Load skill', { exact: true }).count(), 1, 'the skill cell shows one tool call');
    assert.equal(await nouns.getByText('Read skill file', { exact: true }).count(), 0);

    assert.equal(await sections.nth(2).getByText('Enable automation', { exact: true }).count(), 1, 'the agent form shows automation');
    assert.equal(await sections.nth(2).getByRole('link', { name: 'Tasks and lists' }).count(), 1);
    const memory = sections.nth(3);
    assert.ok(await memory.getByText('Reviewer for Maya Chen', { exact: false }).first().isVisible(), 'the memory credits the agent that wrote it');
    for (const path of ['checklists/review.md', 'runbooks/release.md']) assert.equal(await memory.locator('li').filter({ hasText: new RegExp(`^${path.replace('.', '\\.')}$`) }).count(), 1, `the agent keeps ${path} as a file`);
    assert.ok(await memory.getByText(/^convoy agent files append MEMORY\.md/).isVisible(), 'the agent saves a correction with convoy agent files');
    assert.ok(await memory.getByText(/^convoy agent files write runbooks\/release\.md/).isVisible(), 'the agent keeps a runbook with convoy agent files');
    assert.ok(!/soul/i.test(await memory.innerText()), 'agents have no soul');
    assert.equal(await memory.locator('h3').count(), 2, 'two memory cells');
    const memoryStage = memory.locator('[inert]').first();
    const memoryFade = async entry => { const [frame, box] = await Promise.all([memoryStage.locator('..').boundingBox(), memoryStage.getByText(entry).boundingBox()]); return box.y + box.height < frame.y + frame.height * 0.58; };
    assert.ok(await memoryFade(/^Deploy notes go to #releases/), 'at 1440 every memory entry sits above the fade');
    assert.equal(await sections.nth(4).locator('li').filter({ hasText: /^models\.md$/ }).count(), 1, 'council keeps models.md as a supporting file');
    assert.ok(await sections.nth(4).getByText('update_skill', { exact: true }).count() > 0);
    // The stage's fade starts 58% down.
    const skillStage = sections.nth(4).locator('[inert]').first();
    const skillFade = async () => { const [frame, step] = await Promise.all([skillStage.locator('..').boundingBox(), skillStage.getByText('1. Prepare', { exact: true }).boundingBox()]); return step.y + step.height < frame.y + frame.height * 0.58; };
    assert.ok(await skillFade(), 'at 1440 a SKILL.md step sits above the fade');
    assert.ok(!text.includes('GPT-6 Astra'), 'every Codex model label is GPT-6.3 Astra');
    const loop = sections.nth(5), diagram = loop.locator('[data-diagram]');
    assert.ok(!/workflow/i.test(await loop.innerText()), 'a prompt chain is not the Workflows feature');
    const stageNames = ['Plan', 'Implement', 'Review', 'UX review', 'Report'];
    assert.deepEqual(await diagram.locator('[data-stage] > div > b').allInnerTexts(), stageNames, 'five numbered stages');
    assert.deepEqual(await diagram.locator('[data-stage]').evaluateAll(all => all.map(stage => stage.querySelectorAll('[data-parallel] [data-node]').length)), [3, 0, 2, 2, 0], 'three planners, two reviewers, two UX reviewers in parallel');
    const models = await diagram.locator('[data-stage]').evaluateAll(all => all.map(stage => ({
      mine: [...stage.querySelectorAll(':scope > div > [data-node]')].map(node => node.children[1].textContent),
      parallel: [...stage.querySelectorAll('[data-parallel] [data-node]')].map(node => ({ model: node.children[1].textContent, vendor: node.children[1].querySelector('svg').getAttribute('aria-label') })),
    })));
    assert.deepEqual(models.flatMap(stage => stage.mine), Array(5).fill('Opus 5.5'), 'your thread runs Opus 5.5 at every stage');
    assert.deepEqual(models.map(stage => stage.parallel.map(node => node.model)), [['Fable 5.2', 'GPT-6.3 Astra', 'Gemini 4 Neon'], [], ['GPT-6.3 Astra', 'Gemini 4 Neon'], ['GPT-6.2 Sol', 'Fable 5.2'], []], 'mixed planners and reviewers; Opus never reviews its own work');
    for (const stage of models) assert.equal(new Set(stage.parallel.map(node => node.vendor)).size, stage.parallel.length, `each parallel group mixes vendors: ${JSON.stringify(stage.parallel)}`);
    assert.ok((await loop.locator('[inert]').innerText()).includes('Fable 5.2, GPT-6.3 Astra and Gemini 4 Neon'), 'the prompt names the same planners');
    assert.equal(await diagram.locator('[data-loop]').count(), 2, 'the review and UX rounds loop back');
    assert.ok(await diagram.locator('[data-node]').evaluateAll(all => all.every(node => node.textContent.startsWith('Your thread') || node.textContent.startsWith('New thread'))), 'each node says whose thread it is');
    const edges = await diagram.locator('[data-node]').evaluateAll(all => [...new Set(all.map(node => { const style = getComputedStyle(node); return `${style.borderTopColor} ${style.borderTopWidth} ${style.borderLeftColor} ${style.backgroundColor}`; }))]);
    assert.equal(edges.length, 1, `every node is the same neutral card: ${edges}`);
    assert.equal(await loop.locator('[data-step]').count(), 0, 'no setup steps');
    const prompt = loop.locator('[inert]');
    assert.equal(await prompt.count(), 1, 'one prompt editor under the diagram');
    assert.ok(await prompt.getByText('Command key', { exact: true }).isVisible());
    assert.deepEqual(await prompt.locator('ol > li > b').allInnerTexts(), stageNames.map(name => `${name}.`), 'each paragraph is numbered and named like the stage it drives');
    assert.ok(/start three new threads/i.test(await prompt.innerText()), 'the prompt tells the agent to start threads');
    for (const internal of ['piar', 'iar:', 'crc', 'planc', 'ux:loop', 'council', 'epic']) assert.ok(!(await loop.innerText()).includes(internal), `no internal prompt name: ${internal}`);
    const stageRows = async () => diagram.locator('[data-parallel]').first().evaluate(group => new Set([...group.children].map(node => Math.round(node.getBoundingClientRect().top))).size);
    assert.equal(await stageRows(), 3, 'at 1440 the planners stack, joined into one merge');
    assert.ok(await page.locator('main [data-command]').evaluateAll(all => all.every(command => command.getClientRects().length === 1)), 'a command never wraps');
    assert.equal(await sections.nth(6).getByText('Update', { exact: true }).count(), 1, 'a template ahead of its copy offers Update');
    assert.equal(await sections.nth(6).getByText('Reset', { exact: true }).count(), 1, 'an edited copy offers Reset');
    assert.equal(await sections.nth(6).locator('[inert]').first().getByText('Engineering', { exact: true }).count(), 4, 'categorized agents get the category nav, as in the product');
    const cli = sections.nth(7);
    for (const group of ['project-agents', 'skills', 'prompts', 'agent files']) assert.equal(await cli.getByText(`convoy ${group} --help`, { exact: true }).count(), 1, `the CLI lists convoy ${group}`);
    for (const tool of ['load_skill', 'install_skill', 'create_project_agent', 'edit_agent_files']) assert.equal(await cli.getByText(tool, { exact: true }).count(), 1, `the MCP list has ${tool}`);
    assert.equal(await cli.getByText('add', { exact: true }).count(), 0, 'convoy skills add has not shipped');
    const descriptions = await cli.locator('dd').evaluateAll(all => all.map(dd => Math.round(dd.getBoundingClientRect().left)));
    assert.equal(new Set(descriptions).size, 1, 'every group starts its descriptions on one line');

    assert.equal(await page.getByRole('link', { name: 'Skills in Convoy' }).getAttribute('href'), 'https://docs.convoy.build/docs/using/skills');
    const more = page.getByRole('navigation', { name: 'More features' }).getByRole('link');
    assert.deepEqual(await more.evaluateAll(links => links.map(link => link.getAttribute('href'))), ['/features/tasks-and-lists', '/features/agent-threads']);

    // At 1024 the three nouns are narrow: every composer keeps its pills and its text inside.
    await page.setViewportSize({ width: 1024, height: 900 });
    const overflow = await nouns.locator('section').evaluateAll(all => all.flatMap(composer => {
      const bar = composer.querySelector('[data-composer-context]').getBoundingClientRect(), input = composer.querySelector('[data-composer-context] + div');
      const pills = [...composer.querySelectorAll('[data-composer-context] > *')].filter(pill => pill.offsetParent && pill.getBoundingClientRect().right > bar.right + 0.5);
      const text = input.firstElementChild;
      return [...pills.map(pill => `${pill.textContent} past the bar`), ...(text.scrollHeight > text.clientHeight + 1 ? ['text over the footer'] : [])];
    }));
    assert.deepEqual(overflow, [], 'at 1024 the composers hold their pills and text');
    const widths = await nouns.locator('[inert]').evaluateAll(all => all.map(mock => mock.getBoundingClientRect().width));
    assert.ok(widths.every(width => width >= 400), `at 1024 each noun gets room, not a third of the row: ${widths}`);
    assert.equal(await stageRows(), 3, 'at 1024 the planners stack');
    // A tablet narrows the memory stage instead of cropping its editor.
    const entriesInFrame = async () => { const frame = await memoryStage.locator('..').boundingBox(); return memoryStage.locator('li').evaluateAll((all, right) => all.every(li => li.getBoundingClientRect().right <= right), frame.x + frame.width); };
    for (const width of [1024, 768]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await entriesInFrame(), `at ${width} every memory entry ends inside the frame`);
      assert.ok(await memoryFade(/^Maya owns billing/), `at ${width} the first memory entry sits above the fade`);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'mocks crop inside the page at 390px');
    const frame = await stage.locator('[inert]').boundingBox(), menuRow = await stage.getByText('/review-webhooks', { exact: true }).boundingBox();
    assert.ok(menuRow.x >= 0 && menuRow.x + menuRow.width <= 390 && menuRow.y + menuRow.height <= frame.y + frame.height, 'at 390 the / menu is in frame');
    assert.ok(await skillFade(), 'at 390 a SKILL.md step sits above the fade');
    assert.ok(await memoryFade(/^Maya owns billing/), 'at 390 the first memory entry sits above the fade');
    assert.ok(await stageRows() < 3, 'at 390 the planners wrap side by side');
    const clipped = await diagram.locator('[data-node], [data-node] *, [data-loop] *').evaluateAll(all => all.filter(el => { const box = el.getBoundingClientRect(); return box.left < 0 || box.right > 390 || el.scrollWidth > el.clientWidth + 1; }).map(el => el.textContent));
    assert.deepEqual(clipped, [], 'at 390 every node reads whole');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Multi-agent work page: a coordinator and its threads, plain-words prompts, review loops, workflows, steps, the Run view and the CLI', async () => {
  const browser = await launchChromium();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    await serve(page);
    await page.goto('https://convoy.localhost/features/multi-agent-work');
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Let one agent run the team');
    assert.equal(await page.locator('main img').count(), 0, 'mocks are drawn in code');
    const mocks = page.locator('main [aria-hidden="true"][inert]');
    for (const mock of await mocks.all()) assert.equal(await mock.getByRole('button').count(), 0);
    assert.equal(await mocks.count(), 9, 'two team cells, the new thread, the workflow stage and its two cells, two run cells and the CLI');

    const sections = page.locator('main section:not(section section):not([aria-labelledby]):not([inert] section):not([data-diagram] section):not([role=tabpanel] section)');
    const titles = await sections.evaluateAll(all => all.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles, ['See the whole team from one thread', 'Ask for a team in plain words', 'Pair an implementer with a reviewer', 'Save the routine as a workflow', 'Gate each stage before the next', 'Recover a run without starting over', 'Run the whole team from a shell']);
    const text = await page.locator('main').innerText();
    for (const word of ['Use cases', 'Best practices', 'Overview', 'council']) assert.ok(!text.includes(word), `no ${word}`);
    assert.equal(await sections.nth(4).evaluate(section => section.querySelector('p').textContent), 'Gates');
    // thread-tab-strip.tsx never cuts a tab: the ones that don't fit go behind a chevron on the last visible tab.
    const wholeTabs = () => page.locator('main [data-tab-strip]').evaluateAll(strips => strips.flatMap(strip => {
      const edge = strip.getBoundingClientRect().right + 0.5;
      const shown = [...strip.querySelectorAll('[data-tab]')].filter(tab => tab.offsetParent);
      const last = shown.at(-1);
      if (!last) return [];
      return shown.filter(tab => tab.getBoundingClientRect().right > edge).map(tab => tab.innerText)
        .concat(shown.length < Number(strip.dataset.count) && ![...last.querySelectorAll('[data-more]')].some(more => more.offsetParent) ? [`no chevron in ${last.innerText}`] : []);
    }));
    assert.deepEqual(await wholeTabs(), [], 'every tab in a strip shows whole at 1440');

    // The diagram: the coordinator as product UI, joined to three child threads mid-run.
    const diagram = page.locator('[data-diagram]');
    const coordinator = diagram.locator('[data-coordinator]');
    assert.equal(await coordinator.getByText('Create thread', { exact: true }).count(), 3, 'the coordinator starts its threads');
    assert.equal(await coordinator.getByText('Send thread message', { exact: true }).count(), 1, 'and messages one');
    assert.equal(await coordinator.locator('[data-sent-by]').count(), 1, 'a reply from another thread is badged');
    const children = diagram.locator('[data-child]');
    assert.deepEqual(await children.evaluateAll(all => all.map(child => child.querySelector('[data-status]').dataset.status)), ['Working', 'Done', 'Waiting']);
    assert.deepEqual(await children.evaluateAll(all => all.map(child => child.children[1].textContent.split(' · ')[1])), ['Opus 5.5', 'Fable 5.2', 'GPT-6.3 Astra'], 'the reviewer runs on another model than the implementer');
    const beside = async () => { const [left, right] = await Promise.all([coordinator.boundingBox(), children.first().boundingBox()]); return right.x > left.x + left.width; };
    assert.ok(await beside(), 'at 1440 the threads sit right of the coordinator');

    const loops = sections.nth(2);
    // The review loop: implementer, reviewer, implementer, reviewer, in a zigzag. Each arrow is a send_thread_message call:
    // it leaves the sender's tool row and lands on the agent-sent bubble that call put in the other thread.
    const blocks = loops.locator('[data-loop-block]');
    assert.deepEqual(await blocks.evaluateAll(all => all.map(block => block.querySelector('[data-model]').textContent)), ['Opus 5.5', 'Fable 5.2', 'Opus 5.5', 'Fable 5.2'], 'the review runs on another model than the build');
    const heads = () => blocks.evaluateAll(all => all.every(block => { const model = block.querySelector('[data-model]'), title = block.querySelector('b'); return model.querySelector('svg') && model.getBoundingClientRect().left > title.getBoundingClientRect().right && block.getBoundingClientRect().right - model.getBoundingClientRect().right < 20; }));
    assert.ok(await heads(), 'each block has its title on the left and the CLI icon and model on the right');
    assert.ok(!/Round \d/.test(await loops.innerText()), 'no round tags');
    assert.ok(!/coordinator/i.test(await loops.innerText()), 'the pair talk to each other directly');
    assert.ok(await blocks.evaluateAll(all => all.every(block => block.querySelector('[data-loop-body]').children.length >= 3)), 'every block is a transcript, not a line');
    assert.ok((await blocks.nth(0).innerText()).includes('All 18 delivery tests pass.'), 'the implementer ends confident');
    assert.ok(/tests miss/.test(await blocks.nth(1).innerText()) && /restart/.test(await blocks.nth(1).innerText()) && /jitter/.test(await blocks.nth(1).innerText()), 'the reviewer finds what the tests missed');
    assert.equal(await blocks.nth(1).getByText('Get thread', { exact: true }).count(), 1, 'the reviewer checks the implementer\'s context');
    assert.equal(await blocks.nth(1).locator('code', { hasText: '/compact' }).count(), 1, 'and sends /compact, written as a command');
    assert.deepEqual(await blocks.evaluateAll(all => all.slice(1).map(block => { const first = block.querySelector('[data-loop-body]').firstElementChild; return first.matches('[data-sent-by]') && !!first.querySelector('[aria-label="Sent by another thread\'s agent"]'); })), [true, true, true], 'each reply opens on the badged message the other agent sent');
    const links = loops.locator('[data-loop-link]');
    assert.deepEqual(await links.allInnerTexts(), ['Asks for a review', 'Sends its findings', 'Asks for a re-review'], 'each arrow says why the call was made');
    assert.ok(await links.evaluateAll(all => all.every(link => /^Send thread message\s*convoy/.test(link.closest('[data-call]').innerText))), 'each arrow leaves a Send thread message row');
    const boxes = () => blocks.evaluateAll(all => all.map(block => { const { left, right, top, bottom } = block.getBoundingClientRect(); return { left, right, top, bottom }; }));
    const zigzag = await boxes();
    assert.ok(zigzag.every((box, i) => i === 0 || (box.top > zigzag[i - 1].top && (i % 2 ? box.left > zigzag[i - 1].right : box.right < zigzag[i - 1].left))), 'at 1440 the blocks zigzag down, left and right');
    // Both ends touch: the arrow's box meets the call row it leaves and the bubble it lands on, within 2px.
    const misses = () => links.evaluateAll(all => all.flatMap(link => {
      const meet = (a, b) => a.left <= b.right + 2 && b.left <= a.right + 2 && a.top <= b.bottom + 2 && b.top <= a.bottom + 2;
      const arrow = link.getBoundingClientRect(), row = link.closest('[data-call]').getBoundingClientRect();
      const bubble = link.closest('[data-loop-block]').nextElementSibling.querySelector('[data-loop-body] > [data-sent-by] > div').getBoundingClientRect();
      return meet(arrow, row) && meet(arrow, bubble) && arrow.width + arrow.height > 60 ? [] : [link.innerText];
    }));
    assert.deepEqual(await misses(), [], 'at 1440 every arrow runs from its call to the message it sent');
    assert.deepEqual(await loops.locator('h3').allInnerTexts(), ['Review on a different model', 'Compact before a long review'], 'the two practices caption the diagram');
    assert.equal(await loops.locator('h3 + p code', { hasText: '/compact' }).count(), 1, '/compact in a caption reads as a command');
    assert.equal(await page.locator('main kbd', { hasText: '/compact' }).count(), 0, 'not as a key');
    assert.equal(await loops.getByRole('link', { name: 'Agent threads' }).getAttribute('href'), '/features/agent-threads');
    for (const gone of ['Mark finished threads done', 'Check back later']) assert.equal(await page.getByText(gone, { exact: true }).count(), 0, `${gone} moved to Agent threads`);

    const workflow = sections.nth(3);
    assert.deepEqual(await workflow.locator('[role=rowheader]').allInnerTexts(), ['Plan', 'Implement', 'Verify']);
    assert.equal(await workflow.locator('[data-workflow-card="prompt"]').count(), 4);
    assert.ok(await workflow.getByText('Ship a task', { exact: true }).first().isVisible(), 'the composer has the workflow armed');
    assert.equal(await workflow.locator('[aria-label="Agent mode: Plan"]').count(), 1, 'in the first prompt step\'s Plan mode');
    const [grid, caption] = await Promise.all([workflow.locator('[data-fit]').boundingBox(), workflow.getByRole('heading', { name: 'The builder remembers the plan' }).boundingBox()]);
    assert.ok(grid.y + grid.height < caption.y, 'the whole grid sits above the stage caption');
    assert.equal(await workflow.locator('[data-fit] [role=row]').first().evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').slice(0, 3).map(track => Math.round(parseFloat(track))).join(' ')), '224 320 320', 'the grid keeps workflow-grid.tsx\'s tracks');
    assert.deepEqual(await workflow.locator('[data-step-status]').evaluateAll(all => all.map(step => step.dataset.stepStatus)), ['completed', 'completed', 'running', 'pending', 'pending', 'pending'], 'the Run view mid-run');
    assert.equal(await workflow.getByText('Running', { exact: true }).count(), 1);

    const tabs = page.getByRole('tablist').getByRole('tab');
    assert.deepEqual(await tabs.allInnerTexts().then(texts => texts.map(text => text.split('\n')[0])), ['BASH STEP', 'WAIT FOR HUMAN', 'PARALLEL LANE']);
    const panel = page.getByRole('tabpanel');
    assert.ok(await panel.getByText('Workflow script "Bash script" exited with code 1.').isVisible(), 'a failing script goes back to the agent');
    assert.equal(await panel.locator('[data-script-request]').count(), 1, 'the script itself is drawn as a script request');
    assert.ok(await panel.getByText('Ship a task — Review — Review webhooks', { exact: true }).count(), 'lane tabs carry the step names');
    for (let i = 0; i < 50 && await tabs.nth(1).getAttribute('aria-selected') !== 'true'; i++) { await tabs.nth(1).click(); await page.waitForTimeout(100); }
    assert.ok(await panel.getByText('Approve', { exact: true }).isVisible(), 'the wait card offers Approve');

    for (let i = 0; i < 50 && await tabs.nth(2).getAttribute('aria-selected') !== 'true'; i++) { await tabs.nth(2).click(); await page.waitForTimeout(100); }
    assert.equal(await panel.getByText('Review only signature checks and error handling in src/webhooks/.', { exact: true }).count(), 1, 'the lane thread got the grid card\'s prompt');
    const run = sections.nth(5);
    assert.deepEqual(await run.locator('[data-run-stage]').allInnerTexts().then(names => names.map(name => name.toUpperCase())), ['PLAN', 'IMPLEMENT', 'VERIFY'], 'the panel lists every stage');
    assert.ok(!(await run.innerText()).includes('installed'), 'a missing runtime creates no thread to retry');
    const failedInFrame = () => run.locator('[data-step-status=failed]').evaluate(row => { const panel = row.closest('ol').parentElement.getBoundingClientRect(); return row.getBoundingClientRect().bottom <= panel.bottom - 20; });
    assert.ok(await failedInFrame(), 'the failed step sits above the panel\'s fade');
    for (const label of ['Retry', 'Skip', 'Cancel this run?']) assert.equal(await run.getByText(label, { exact: true }).count(), 1, `the Run view shows ${label}`);
    const cli = sections.nth(6);
    for (const group of ['threads', 'workflows', 'workflows runs']) assert.equal(await cli.getByText(`convoy ${group} --help`, { exact: true }).count(), 1, `the CLI lists convoy ${group}`);
    for (const tool of ['create_thread', 'send_thread_message', 'mark_thread_done']) assert.equal(await cli.getByText(tool, { exact: true }).count(), 1);
    assert.ok(!/start_workflow|workflow_run/.test(await cli.innerText()), 'workflows have no MCP tools');

    assert.equal(await page.getByRole('link', { name: 'Workflows', exact: true }).getAttribute('href'), 'https://docs.convoy.build/docs/using/workflows');
    const more = page.getByRole('navigation', { name: 'More features' }).getByRole('link');
    assert.deepEqual(await more.evaluateAll(links => links.map(link => link.getAttribute('href'))), ['/features/agents-and-skills', '/features/agent-threads']);

    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'mocks crop inside the page at 390px');
    assert.ok(!(await beside()), 'at 390 the threads stack under the coordinator');
    const stacked = await boxes();
    assert.ok(stacked.every((box, i) => box.left >= 0 && box.right <= 390 && (i === 0 || (box.top > stacked[i - 1].bottom && (i % 2 ? box.left > stacked[i - 1].left : box.left < stacked[i - 1].left)))), 'at 390 the blocks stack, indented in turn');
    assert.deepEqual(await misses(), [], 'at 390 every arrow still runs from its call to its message');
    assert.ok(await heads(), 'and each block keeps its model on the right');
    assert.deepEqual(await loops.locator('[data-diagram] *').evaluateAll(all => all.filter(el => el.offsetParent && [...el.childNodes].some(node => node.nodeType === 3 && node.textContent.trim()) && parseFloat(getComputedStyle(el).fontSize) < 12).map(el => el.textContent)), [], 'no diagram text under 12px at 390');
    assert.deepEqual(await wholeTabs(), [], 'every tab in a strip shows whole at 390');
    assert.ok(await failedInFrame(), 'and at 390');
    assert.ok(await run.locator('[data-step-status] [data-step-title]').evaluateAll(all => all.every(title => title.scrollWidth <= title.clientWidth + 1)), 'every step title reads whole at 390');
    assert.ok(await workflow.locator('[data-fit] [role=columnheader]').evaluateAll(all => all.filter(header => header.offsetParent).every(header => header.getBoundingClientRect().right <= innerWidth + 0.5)), 'both lane headers sit whole inside the page at 390');
    assert.ok(await children.evaluateAll(all => all.every(child => { const box = child.getBoundingClientRect(); return box.left >= 0 && box.right <= 390 && child.scrollWidth <= child.clientWidth + 1; })), 'every child thread reads whole');
    await page.setViewportSize({ width: 1024, height: 800 });
    assert.deepEqual(await misses(), [], 'at 1024 every arrow runs from its call to its message');
    assert.ok(await workflow.locator('[data-fit] [role=columnheader]').evaluateAll(all => all.every(header => header.getBoundingClientRect().right <= innerWidth)), 'every lane header fits the stage at 1024');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Checks and evidence page: proof on the task, judgment calls, Checklists, reruns, pull requests and the CLI', async () => {
  const browser = await launchChromium();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    await serve(page);
    await page.goto('https://convoy.localhost/features/checks-and-evidence');
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Agents answer your checklist with proof');
    assert.equal(await page.locator('main img').count(), 0, 'mocks are drawn in code');
    const mocks = page.locator('main [aria-hidden="true"][inert]');
    for (const mock of await mocks.all()) assert.equal(await mock.getByRole('button').count(), 0);
    assert.equal(await mocks.count(), 13, 'the hero, two stages, the Settings and CLI splits, and eight cells');

    const sections = page.locator('main section:not(section section):not([aria-labelledby]):not([inert] section)');
    const titles = await sections.evaluateAll(all => all.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles, ['See proof, not just “done”', "Ask the questions CI can't answer", 'Write the questions once', 'Send back only what failed', 'Put your questions on every pull request', 'Report a Check with one command']);
    const text = await page.locator('main').innerText();
    for (const word of ['Use cases', 'Best practices', 'Overview', 'never block']) assert.ok(!text.includes(word), `no ${word}`);

    const hero = mocks.first();
    assert.ok((await hero.innerText()).includes('3/5 checks passed'), 'the hero is the reply checks card');
    assert.equal(await hero.getByText('Not reported', { exact: true }).count(), 1, 'a skipped Check reads Not reported');

    // The thread's Checks tab: the task's results, Mobile layout open on its note and screenshots, the whole panel in frame.
    const stage = sections.nth(0).locator('[inert]').first();
    assert.ok(await stage.getByText('The Retry button wraps under the status at 390px.', { exact: true }).isVisible());
    assert.equal(await stage.getByText('Reported 2h ago', { exact: true }).count(), 1, 'a result from the thread on screen shows its time only');
    assert.equal(await stage.getByText('Pending', { exact: true }).count(), 1, 'one Check is still pending');
    const [frame, last] = await Promise.all([stage.locator('..').boundingBox(), stage.getByText('Performance impact', { exact: true }).last().boundingBox()]);
    assert.ok(last.y + last.height <= frame.y + frame.height, 'the last row is inside the stage frame');
    assert.ok((await sections.nth(0).locator('[inert]').nth(1).innerText()).includes('Reported 2h ago by Alex Morgan in “Implement retries”'), 'a teammate sees who reported it and in which thread');

    // On a tablet the stage crops the thread, not the Checks tab.
    for (const width of [1024, 768]) {
      await page.setViewportSize({ width, height: 900 });
      const box = await stage.locator('..').boundingBox();
      for (const text of ['Run checks', 'The Retry button wraps under the status at 390px.']) {
        const item = await stage.getByText(text, { exact: true }).filter({ visible: true }).first().boundingBox();
        assert.ok(item.x >= box.x && item.x + item.width <= box.x + box.width, `${text} is in frame at ${width}px`);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    const judgments = sections.nth(1);
    assert.equal(await judgments.locator('[data-step]').count(), 0, 'parallel facts, not steps');
    const bottoms = await judgments.locator('[inert]').evaluateAll(all => all.map(mock => Math.round(mock.getBoundingClientRect().bottom)));
    assert.equal(new Set(bottoms).size, 1, 'the three rows share one bottom line');
    for (const value of ['High', '12 cases', 'Signature test cases', 'No browser in this environment.']) assert.equal(await judgments.getByText(value, { exact: true }).count(), 1, `shows ${value}`);

    const settings = sections.nth(2);
    assert.equal(await settings.locator('h3').count(), 2, 'two practice captions beside Settings → Checks');
    for (const key of ['merge-risk', 'mobile', 'performance']) assert.equal(await settings.getByText(key, { exact: true }).count(), 1, `the ${key} key badge`);
    assert.equal(await settings.getByText('Pull requests', { exact: true }).count(), 2, 'a Checklist is the Pull requests default, which adds the Pull requests group');

    const reruns = sections.nth(3);
    for (const item of ['Pending and failed', 'All checks', 'Switch checklist', 'Pull request review']) assert.equal(await reruns.getByText(item, { exact: true }).count(), 1, `the Run checks menu has ${item}`);
    const message = await reruns.locator('[inert]').nth(1).innerText();
    for (const line of ['Run the pending and failed checks for this task:', '- `mobile` Mobile layout:', '- `performance` Performance impact:']) assert.ok(message.includes(line), `the sent message has ${line}`);
    assert.equal(await reruns.locator('[data-step]').count(), 3, 'menu, message and history are steps');
    const rerunBottoms = await reruns.locator('[inert]').evaluateAll(all => all.map(mock => Math.round(mock.getBoundingClientRect().bottom)));
    assert.equal(new Set(rerunBottoms).size, 1, 'the three mocks share one bottom line');
    assert.equal(await reruns.getByText('Older result', { exact: true }).count(), 1, 'the rerun keeps its older result');

    const prs = sections.nth(4);
    assert.equal(await prs.getByText('Outdated', { exact: true }).count(), 1, 'a result from an older head is Outdated');
    assert.equal(await prs.getByText('GitHub checks: 3/3', { exact: true }).count(), 1, "GitHub's own checks sit under the Pull request checks card");
    assert.equal(await prs.getByText('Publish results to the Git host', { exact: true }).count(), 1);
    assert.equal(await prs.getByRole('link', { name: 'Pull requests' }).count(), 1);

    const cli = sections.nth(5);
    for (const command of ['convoy threads checks', '--check mobile --passed', 'get_checks', 'create_checklist']) assert.ok((await cli.innerText()).includes(command), `the CLI section shows ${command}`);

    assert.equal(await page.getByRole('link', { name: 'Checks', exact: true }).getAttribute('href'), 'https://docs.convoy.build/docs/using/checks');
    assert.deepEqual(await page.getByRole('navigation', { name: 'More features' }).getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href'))), ['/features/pull-requests', '/features/plans-and-artifacts']);

    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll at 390px');
    const narrow = await stage.locator('..').boundingBox();
    for (const text of ['Mobile layout', 'The Retry button wraps under the status at 390px.']) {
      const box = await stage.getByText(text, { exact: true }).filter({ visible: true }).first().boundingBox();
      assert.ok(box.x >= narrow.x && box.x + box.width <= narrow.x + narrow.width + 1, `${text} is in frame at 390px`);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('Watch Tower page: the team view, your own queue, three steps, batch close-out, usage and the CLI', async () => {
  const browser = await launchChromium();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    await serve(page);
    await page.goto('https://convoy.localhost/features/watch-tower');
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'See where every agent on your team stands');
    assert.equal(await page.locator('main img').count(), 0, 'mocks are drawn in code');
    const mocks = page.locator('main [aria-hidden="true"][inert]');
    assert.equal(await mocks.count(), 12, 'the hero, a stage, three splits, three steps and four cells');

    const sections = page.locator('main section:not(section section):not([aria-labelledby]):not([inert] section)');
    const titles = await sections.evaluateAll(all => all.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles, ['Spot the blocked agent, and whose it is', 'Never be the reason an agent waits', 'Clear the queue in order', 'Close out the morning in one pass', 'Know what the team spends on agents', 'Work your queue from the terminal']);
    const text = await page.locator('main').innerText();
    for (const word of ['Use cases', 'Best practices', 'Overview', 'step in', 'answer for them', 'desktop', 'sits waiting']) assert.ok(!text.toLowerCase().includes(word.toLowerCase()), `no ${word}`);

    // Hero: three teammates, one per section, each row naming its owner.
    const hero = await mocks.first().innerText();
    for (const line of ['Running', 'Waiting for input', 'Needs review', 'Priya Shah', 'Maya Chen', 'Sam Rivera']) assert.ok(hero.includes(line), `the hero shows ${line}`);

    // The team stage starts at the blocked sections: teammates' rows carry their owner; your own carry the branch.
    const team = sections.nth(0).locator('[inert]').first();
    assert.deepEqual(await team.locator('h3').allInnerTexts(), ['Waiting for input', 'Failed', 'Needs review'], 'the team sections, blocked first');
    assert.ok((await team.innerText()).includes('Waiting for the thread owner\'s input.'), 'team descriptions name the owner');
    assert.ok(await team.getByText('plan/retry-limit', { exact: true }).count() > 0, 'your own row has its branch');
    const failed = await team.locator('[data-bucket="failed"]').boundingBox();
    const stageCaption = await page.getByRole('heading', { name: 'Know who to nudge' }).boundingBox();
    assert.ok(failed.y + failed.height < stageCaption.y - 64, 'the blocked sections end well above the caption; Needs review fades out');

    // Only mine stays in the project, as the sidebar's Watch Tower does, and the toast quotes the question.
    const mine = sections.nth(1).locator('[inert]').first();
    assert.deepEqual([...new Set(await mocks.locator('[data-project]').allTextContents())], ['Northstar'], 'every row is in one project');
    assert.ok(!/every project|across projects/.test(text), 'the copy claims one project');
    assert.equal(await mine.getByText('is waiting for your input', { exact: true }).count(), 1);
    assert.ok((await mine.innerText()).includes('Should a delivery stop retrying after five attempts'), 'the toast quotes the question');

    const steps = sections.nth(2);
    assert.equal(await steps.locator('[data-step]').count(), 3, 'unblock, fix, review are steps');
    assert.deepEqual(await steps.locator('[inert] h3').allInnerTexts(), ['Waiting for your input', 'Failed', 'Needs your review'], 'the steps run through the sections in order');
    for (const [i, word] of [[0, 'Waiting'], [1, 'Failed']]) assert.ok(await steps.locator('[inert]').nth(i).getByText(word, { exact: true }).count() > 0, `step ${i + 1}'s cards read ${word}`);
    const stepBottoms = await steps.locator('[inert]').evaluateAll(all => all.map(mock => Math.round(mock.getBoundingClientRect().bottom)));
    assert.equal(new Set(stepBottoms).size, 1, 'the three mocks share one bottom line');

    const closeOut = sections.nth(3).locator('[inert]').first();
    assert.deepEqual(await closeOut.locator('section h3').allInnerTexts(), ['Needs your review', 'Done'], 'finished work, then Done');
    for (const item of ['3 selected', 'Mark as read', 'Mark as done', 'Delete']) assert.equal(await closeOut.getByText(item, { exact: true }).count(), 1, `the bulk actions show ${item}`);

    const usage = sections.nth(4);
    for (const item of ['Spend by member', 'Tokens by model', 'Most expensive tasks', 'Task cost', 'Thread cost', '$162.40 / $41.80']) assert.ok(await usage.getByText(item, { exact: true }).count() > 0, `usage shows ${item}`);

    const cli = await sections.nth(5).innerText();
    for (const command of ['list_threads', 'send_thread_message', 'mark_thread_done']) assert.ok(cli.includes(command), `the CLI section shows ${command}`);
    const at = ['list', 'send', 'get', 'done'].map(command => cli.indexOf(`convoy threads ${command}`));
    assert.ok(at[0] >= 0 && at.every((index, i) => i === 0 || index > at[i - 1]), 'the terminal answers first and marks done last, as section 3 does');

    assert.equal(await page.getByRole('link', { name: 'AI threads', exact: true }).getAttribute('href'), 'https://docs.convoy.build/docs/using/ai-threads');
    assert.deepEqual(await page.getByRole('navigation', { name: 'More features' }).getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href'))), ['/features/agent-threads', '/features/multi-agent-work']);

    // Nothing in a mock paints over a caption: hit-test each caption title with the mocks made hit-testable.
    const coveredCaptions = () => page.evaluate(() => {
      const mocks = [...document.querySelectorAll('main [inert]')];
      const titles = [...document.querySelectorAll('main h3')].filter(title => !title.closest('[inert]'));
      mocks.forEach(mock => mock.removeAttribute('inert'));
      const covered = titles.filter(title => {
        title.scrollIntoView({ block: 'center', behavior: 'instant' });
        const range = document.createRange();
        range.selectNodeContents(title);
        const box = range.getBoundingClientRect();
        return [0.05, 0.25, 0.5, 0.75, 0.95].some(at => !title.contains(document.elementFromPoint(box.x + box.width * at, box.y + box.height / 2)));
      }).map(title => title.innerText);
      mocks.forEach(mock => mock.setAttribute('inert', ''));
      return covered;
    });
    assert.deepEqual(await coveredCaptions(), [], 'no mock covers a caption at 1440px');

    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll at 390px');
    assert.deepEqual(await coveredCaptions(), [], 'no mock covers a caption at 390px');
    // On a phone the team stage drops Running, so a Waiting row with its owner sits above the caption.
    const owner = await team.getByText('Maya Chen', { exact: true }).filter({ visible: true }).first().boundingBox();
    const caption = await page.getByRole('heading', { name: 'Know who to nudge' }).boundingBox();
    assert.ok(owner.y + owner.height < caption.y - 24 && owner.x + owner.width <= 390, 'the Waiting row and its owner are above the stage caption');
    const toast = await mine.getByText('is waiting for your input', { exact: true }).boundingBox();
    assert.ok(toast.x >= 0 && toast.x + toast.width <= 390, 'the toast is in frame');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('Pull requests page: Guides, the work behind it, the list, review and merge, Fix, pull request watch and the CLI', async () => {
  const browser = await launchChromium();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    await serve(page);
    await page.goto('https://convoy.localhost/features/pull-requests');
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Review pull requests with the work behind them');
    assert.equal(await page.locator('main img').count(), 0, 'mocks are drawn in code');
    const mocks = page.locator('main [aria-hidden="true"][inert]');
    for (const mock of await mocks.all()) assert.equal(await mock.getByRole('button').count(), 0);
    assert.equal(await mocks.count(), 16, 'the hero, three stages, ten cells, the list and the CLI');

    const sections = page.locator('main section:not(section section):not([aria-labelledby]):not([inert] section)');
    const titles = await sections.evaluateAll(all => all.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles, ['Read the change in order, not file by file', 'Open the task, threads and proof from the pull request', 'See every pull request in the project', 'Review and merge without leaving Convoy', 'Turn a red check into a fix', 'Let the agent babysit its pull request', 'Attach and watch from the shell']);
    const labels = await sections.evaluateAll(all => all.map(section => section.querySelector('p').innerText.toLowerCase()));
    for (const word of ['overview', 'how to', 'use cases', 'best practices']) assert.ok(!labels.some(label => label.includes(word)), `no ${word} label`);
    const text = await page.locator('main').innerText();
    for (const word of ['Use cases', 'Best practices', 'as they were built', 'order it was built']) assert.ok(!text.includes(word), `no ${word}`);
    // OS-2805's ChecksCard: counts worst first, no "n/m" titles, no "·"-joined subtitle.
    assert.ok(!/Pull request checks: \d|\d\/\d passed|Pull request review ·/.test(text), 'check cards follow the current ChecksCard');

    // The hero is a Guide step under the reader's tab row, Guide active.
    const hero = mocks.first();
    for (const item of ['02 / 02', 'Delivery history', 'Product:']) assert.ok((await hero.innerText()).includes(item), `the hero is one Guide step with ${item}`);
    assert.equal(await hero.locator('[data-active]').innerText(), 'Guide');

    // Guides: the Guide tab of #128, then a Follow-up guide and the project's Guide prompt.
    const guides = sections.nth(0);
    const stage = guides.locator('[inert]').first();
    assert.deepEqual(await stage.locator('[class*="readerTabs"] > span:not([class*="corner"])').allInnerTexts(), ['Overview', 'Guide', 'Commits', 'Diff']);
    assert.equal(await stage.getByText('Question: Should 429 responses honour the Retry-After header?', { exact: true }).count(), 1);
    const since = guides.getByText('Since 4f2a91c: 1 updated, 1 unchanged', { exact: true });
    const cell = await guides.locator('[inert]').nth(1).boundingBox();
    assert.ok((await since.boundingBox()).y >= cell.y, 'the follow-up bar is in its cell, not cropped above it');
    assert.ok(await since.evaluate(node => node.scrollWidth <= node.clientWidth), 'the follow-up counts read whole at 1440px');
    const followUp = await guides.locator('[inert]').nth(1).innerText();
    assert.equal(await guides.getByText('Updated', { exact: true }).count(), 1);
    assert.ok(followUp.includes('Attempts group under their delivery') && !followUp.includes('Each attempt gets its own row') && !followUp.includes('Product:'), 'the Updated step matches its What changed note');
    assert.equal(await guides.getByText('Save prompt', { exact: true }).isVisible(), true, 'the Guide prompt cell shows its Save prompt button');
    // The prompt's last line sits whole inside the textarea.
    const lastLine = () => guides.locator('pre').filter({ hasText: 'How to write the guide' }).evaluate(pre => {
      const range = document.createRange(), at = pre.textContent.indexOf('- Skip');
      range.setStart(pre.firstChild, at); range.setEnd(pre.firstChild, pre.textContent.length);
      return range.getBoundingClientRect().bottom <= pre.getBoundingClientRect().bottom - 4;
    });
    assert.ok(await lastLine(), 'the Guide prompt shows all five lines at 1440px');

    // The task its branch names, the threads on it, the Checklist's answers and the task's Checks beside GitHub's.
    const context = sections.nth(1);
    assert.equal(await context.locator('[data-step]').count(), 0, 'parallel facts, not steps');
    assert.equal(await context.locator('[inert]').count(), 4, 'four cells, two across');
    assert.ok((await context.locator('[inert]').first().innerText()).includes('ns-142-webhook-retries'), 'the branch carries the ref');
    assert.equal(await context.locator('[inert]').first().getByText('NS-142', { exact: true }).count(), 1, 'the Tasks property shows NS-142');
    assert.equal(await context.getByRole('link', { name: 'Checks and evidence' }).getAttribute('href'), '/features/checks-and-evidence');
    assert.equal(await context.getByText('Pull request checks', { exact: true }).count(), 1, 'the Checklist card');
    assert.equal(await context.getByText('1 warning, 2 passed, 1 not run', { exact: true }).count(), 1, 'counts worst first, joined by commas');
    assert.equal(await context.getByText('NS-142 task checks').count(), 1, 'the Evidence card');
    assert.equal(await context.getByText('1 failed, 3 passed, 1 not run', { exact: true }).count(), 1);
    assert.ok(await context.getByText('Mobile layout', { exact: true }).isVisible(), 'the failed Check reads whole');
    assert.equal(await context.getByText('Not run', { exact: true }).count(), 2, 'a Check with no result says Not run');

    // The list fills its frame: no empty band under Closed.
    const list = sections.nth(2);
    for (const item of ['Open', 'Drafts', 'Closed', 'Stack 2/3', 'Search pull requests…']) assert.equal(await list.getByText(item, { exact: true }).count(), 1, `the list shows ${item}`);
    const [closed, listFrame] = await Promise.all([list.getByText('Closed', { exact: true }).boundingBox(), list.locator('[inert]').boundingBox()]);
    assert.ok(closed.y + closed.height <= listFrame.y + listFrame.height && listFrame.y + listFrame.height - closed.y - closed.height < 48, 'Closed ends near the frame bottom');

    // Review and merge: Reviewed on retry.ts, a pending comment, a blocked Merge status under its button, and the stack.
    const review = sections.nth(3);
    const diff = review.locator('[inert]').first();
    assert.equal(await diff.locator('[data-checked]').count(), 1, 'retry.ts is marked Reviewed');
    assert.equal(await diff.getByText('Pending', { exact: true }).count(), 1);
    const [button, popover, frame] = await Promise.all([diff.locator('[data-pressed]').boundingBox(), diff.getByText('Merge status', { exact: true }).nth(1).locator('..').boundingBox(), diff.locator('..').boundingBox()]);
    assert.ok(Math.abs(button.x + button.width - (popover.x + popover.width)) <= 1 && popover.y > button.y + button.height, 'the popover hangs under Merge status, aligned to its end');
    assert.ok(popover.y + popover.height <= frame.y + frame.height, 'the whole popover is in the stage frame');
    assert.equal(await diff.getByText('Changes requested', { exact: true }).count(), 1, 'Merge status shows what blocks the merge');
    assert.equal(await review.getByText('Request changes', { exact: true }).count(), 0, 'no Finish your review cell');
    for (const layer of ['#133', '#132', '#131', 'main']) assert.equal(await review.getByText(layer, { exact: true }).count(), 1, `the stack map lists ${layer}`);
    assert.deepEqual(await review.locator('kbd').allInnerTexts(), ['Shift+K', 'Shift+J']);
    const stackCell = review.locator('[inert]').nth(1);
    const [stackMock, stackArea] = await Promise.all([stackCell.locator(':scope > div > div').boundingBox(), stackCell.locator(':scope > div').boundingBox()]);
    assert.ok(Math.abs(stackMock.x + stackMock.width - stackArea.x - stackArea.width) <= 1, 'the stack map hangs at the end of its cell, under its button');

    // Fix: #126, the conflicting pull request, not the #128 the watch shows.
    const fix = sections.nth(4);
    assert.equal(await fix.locator('[inert]').first().getByText('Fix', { exact: true }).count(), 2, 'Fix on the Conflicts card and the failed checks card');
    assert.equal(await fix.locator('[inert]').first().getByText('Resolve on GitHub', { exact: true }).count(), 1);
    assert.ok((await fix.locator('[inert]').nth(1).innerText()).includes('Rebase #126 on main, resolve the conflicts, and push.'), 'the thread got the drafted message');
    assert.ok(!(await fix.innerText()).includes('retry.test.ts'), 'Fix does not repeat the watch story');
    const fixBottoms = await fix.locator('[inert] > div > *').evaluateAll(all => all.map(mock => Math.round(mock.getBoundingClientRect().bottom)));
    assert.equal(new Set(fixBottoms).size, 1, 'the two Fix mocks share one bottom line');

    // Watch: the agent starts it, failed checks and review comments wake it, all badged GitHub.
    const watch = sections.nth(5);
    assert.ok((await watch.innerText()).includes('convoy threads watch-pr'), 'the agent starts the watch');
    assert.ok(!(await watch.innerText()).includes('gh pr create'), 'no gh pr create row');
    assert.equal(await watch.getByText('GitHub', { exact: true }).count(), 2, 'both watch messages are badged GitHub');
    assert.ok((await watch.locator('[inert]').nth(1).innerText()).includes('sam commented on convex/webhooks/retry.test.ts: "Can we also cover a 429?'), 'a review comment wakes the agent');
    assert.equal(await watch.getByRole('link').count(), 0, 'the Checks and evidence link moved with the Checklist');
    const watchCaption = () => watch.getByRole('heading', { name: 'Nobody relays what CI said' }).boundingBox();
    const secondRun = () => watch.getByText(/^The fifth attempt still schedules a retry/).boundingBox();
    assert.ok((await secondRun()).y + (await secondRun()).height < (await watchCaption()).y - 72, 'the second run reads above the caption at 1440px');

    const cli = sections.nth(6);
    for (const command of ['convoy threads attach-pr', 'convoy threads watch-pr', 'unwatch-pr', 'read-guide', 'submit-guide', 'attach_pull_request_to_thread', 'read_pull_request_guide', 'submit_pull_request_guide']) assert.ok((await cli.innerText()).includes(command), `the CLI section shows ${command}`);

    assert.ok(!(await page.locator('main').innerText()).includes('Reader tabs'), 'no Details row for tabs the mocks already show');
    assert.equal(await page.getByRole('link', { name: 'Set up the GitHub integration', exact: true }).getAttribute('href'), 'https://docs.convoy.build/docs/deployment/github-integration');
    assert.deepEqual(await page.getByRole('navigation', { name: 'More features' }).getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href'))), ['/features/checks-and-evidence', '/features/agent-threads']);

    const inFrame = async (section, text, nth = 0, area = section.locator('[inert]').first().locator('..')) => {
      const [box, frame] = await Promise.all([section.getByText(text, { exact: true }).nth(nth).boundingBox(), area.boundingBox()]);
      return box.x >= frame.x && box.x + box.width <= frame.x + frame.width + 1 && box.y + box.height <= frame.y + frame.height;
    };

    await page.setViewportSize({ width: 1024, height: 800 });
    for (const nth of [0, 1]) assert.ok(await inFrame(review, 'Reviewed', nth), `Reviewed ${nth + 1} is in the review stage at 1024px`);
    const [tab, threadCell] = await Promise.all([fix.locator('[inert]').nth(1).locator('[data-active]', { hasText: '#126' }).boundingBox(), fix.locator('[inert]').nth(1).boundingBox()]);
    assert.ok(tab.x >= threadCell.x && tab.x + tab.width <= threadCell.x + threadCell.width - 40, 'the sidebar tab #126 is in its cell at 1024px');
    assert.ok((await secondRun()).y + (await secondRun()).height < (await watchCaption()).y - 72, 'the second run reads above the caption at 1024px');

    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll at 390px');
    assert.ok(await inFrame(review, 'Reviewed'), 'Reviewed is in the review stage at 390px');
    const [pending, reader] = await Promise.all([diff.getByText(/^Agreed\./).boundingBox(), diff.boundingBox()]);
    assert.ok(pending.y + pending.height <= reader.y + reader.height, 'the pending comment reads whole at 390px');
    // A phone shows the first file header and diff lines above the stage's fade.
    const [pre, guideStage] = await Promise.all([stage.locator('pre').first().boundingBox(), stage.locator('..').boundingBox()]);
    assert.ok(pre.y + 60 <= guideStage.y + guideStage.height * 0.58, 'three diff lines sit above the fade at 390px');
    assert.ok(await lastLine(), 'the Guide prompt shows all five lines at 390px');
    assert.ok(await inFrame(fix, /Rebase #126 on main, resolve the conflicts, and push\.$/, 0, fix.locator('[inert]').nth(1)), 'the Fix thread keeps its sent message at 390px');
    assert.ok((await context.getByText('Pull request checks', { exact: true }).boundingBox()).height <= 21, 'the Checklist card title stays on one line at 390px');
    // The failed check's line, measured on its text, sits above the caption's backing.
    const line = await watch.getByText(/Checks failed on 1d8b6f0/).evaluate(node => {
      const text = node.firstChild, range = document.createRange(), at = text.data.indexOf('  - test');
      range.setStart(text, at); range.setEnd(text, at + 8);
      return range.getBoundingClientRect().bottom;
    });
    assert.ok(line < (await watchCaption()).y - 72, 'the failed check is above the stage caption at 390px');
    assert.ok(await guides.getByText('Only what changed', { exact: true }).isVisible(), 'the follow-up switch is in its cell at 390px');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
