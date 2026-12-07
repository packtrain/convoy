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

test('Environments page: overview, first use, three steps, modes, use cases, team environments soon and the CLI', { skip: !built && 'build with LANDING_FEATURE_PAGES=1' }, async () => {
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
    assert.equal(await page.locator('main [aria-hidden="true"][inert]').count(), 14, 'the hero crop, the CLI stage, four splits, three steps, four use cases and the CLI cell');
    assert.equal(await page.getByRole('heading', { name: 'Set up Northstar on dev-box' }).count(), 0, 'the popup title stays out of the outline');

    const sections = page.locator('main section:not(section section):not([aria-labelledby])');
    const titles = await sections.evaluateAll(all => all.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles, ['Choose where each agent runs', 'Enroll once, use it in every project', 'Put a machine to work', 'Keep each project in its own sandbox', 'Match the machine to the job', 'Share one machine with the whole team', 'Manage every machine from one terminal']);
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
    assert.equal(await sections.nth(3).getByText('Project separation', { exact: true }).count(), 1, 'the modes mock is the TUI choice');
    assert.equal(await sections.nth(4).locator('h3').count(), 4, 'four use cases');
    assert.ok(await sections.nth(4).getByText('--deployment', { exact: false }).count() > 0, 'a strict container allows the backend');
    assert.equal(await sections.nth(4).getByText('Environment maya-mbp/review enrolled. Find it in Settings → Environments.', { exact: true }).count(), 1, 'enroll prints the server name');
    assert.equal(await sections.nth(4).getByText('Existing folder', { exact: true }).count(), 0);
    assert.ok(await sections.nth(2).getByText('New worktree', { exact: true }).isVisible(), 'step 3 names the new worktree');
    assert.equal(await sections.nth(2).getByText('New worktree', { exact: true }).evaluate(label => getComputedStyle(label.parentElement).color), 'rgb(81, 162, 255)', 'a selected New worktree is text-info blue');
    assert.ok(await sections.nth(4).getByText('dedupe-keys', { exact: true }).count() > 0, 'a use case shows one worktree per agent');

    const soon = page.locator('main [data-soon]');
    assert.equal(await soon.count(), 1, 'one Coming soon tag');
    assert.equal(await sections.nth(5).locator('[data-soon]').count(), 1, 'on Team environments');
    // A diagram, not a screen: three teammates' threads wired to one isolated team machine, each on its own worktree.
    const team = sections.nth(5), diagram = team.locator('[aria-hidden="true"][inert]');
    assert.equal(await diagram.count(), 1, 'Team environments has one decorative diagram');
    for (const text of ['Maya Chen', 'Priya Shah', 'Sam Rivera', 'NS-142', 'NS-136', 'NS-134', 'build-01', 'Team environment', 'retry-backoff', 'url-filters', 'retry-metrics']) assert.ok(await diagram.getByText(text, { exact: true }).count() > 0, `the diagram shows ${text}`);
    assert.equal(await diagram.locator('[data-machine]').getByText(/^isolated$/i).count(), 1, 'the machine is isolated');
    const [sender, machine] = await Promise.all([box(diagram.getByText('Sam Rivera', { exact: true })), box(diagram.locator('[data-machine]'))]);
    assert.ok(sender.x + sender.width < machine.x, 'at 1440 the teammates sit left of the machine');

    const cli = sections.nth(6);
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
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Agents and skills page: the shared playbook, three nouns, agents, skills, prompts, templates and the CLI', { skip: !built && 'build with LANDING_FEATURE_PAGES=1' }, async () => {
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
    assert.equal(await mocks.count(), 14, 'the hero, three stages, the editor and CLI splits, three nouns, two skill cells, the prompt editor and two template cells');

    // The hero crop's composer is a section too, so mocks are left out.
    const sections = page.locator('main section:not(section section):not([aria-labelledby]):not([inert] section)');
    const titles = await sections.evaluateAll(all => all.map(section => section.querySelector('h2').innerText.replace(/\s+/g, ' ')));
    assert.deepEqual(titles, ['Reach the whole playbook from any thread', 'Know when to use an agent, a skill or a prompt', 'Turn your review instructions into a Reviewer', 'Stop pasting long procedures into threads', 'Run a team of models from one command', 'Roll it out to every project', 'Script it, or let an agent do it']);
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
    assert.equal(await sections.nth(3).locator('li').filter({ hasText: /^models\.md$/ }).count(), 1, 'council keeps models.md as a supporting file');
    assert.ok(await sections.nth(3).getByText('update_skill', { exact: true }).count() > 0);
    // The stage's fade starts 58% down.
    const skillStage = sections.nth(3).locator('[inert]').first();
    const skillFade = async () => { const [frame, step] = await Promise.all([skillStage.locator('..').boundingBox(), skillStage.getByText('1. Prepare', { exact: true }).boundingBox()]); return step.y + step.height < frame.y + frame.height * 0.58; };
    assert.ok(await skillFade(), 'at 1440 a SKILL.md step sits above the fade');
    assert.ok(!text.includes('GPT-6 Astra'), 'every Codex model label is GPT-6.2 Astra');
    const loop = sections.nth(4), diagram = loop.locator('[data-diagram]');
    assert.ok(!/workflow/i.test(await loop.innerText()), 'a prompt chain is not the Workflows feature');
    const stageNames = ['Plan', 'Implement', 'Review', 'UX review', 'Report'];
    assert.deepEqual(await diagram.locator('[data-stage] > div > b').allInnerTexts(), stageNames, 'five numbered stages');
    assert.deepEqual(await diagram.locator('[data-stage]').evaluateAll(all => all.map(stage => stage.querySelectorAll('[data-parallel] [data-node]').length)), [3, 0, 2, 2, 0], 'three planners, two reviewers, two UX reviewers in parallel');
    const models = await diagram.locator('[data-stage]').evaluateAll(all => all.map(stage => ({
      mine: [...stage.querySelectorAll(':scope > div > [data-node]')].map(node => node.children[1].textContent),
      parallel: [...stage.querySelectorAll('[data-parallel] [data-node]')].map(node => ({ model: node.children[1].textContent, vendor: node.children[1].querySelector('svg').getAttribute('aria-label') })),
    })));
    assert.deepEqual(models.flatMap(stage => stage.mine), Array(5).fill('Opus 5.5'), 'your thread runs Opus 5.5 at every stage');
    assert.deepEqual(models.map(stage => stage.parallel.map(node => node.model)), [['Fable 5.2', 'GPT-6.2 Astra', 'Gemini 4 Neon'], [], ['GPT-6.2 Astra', 'Gemini 4 Neon'], ['GPT-6.2 Sol', 'Fable 5.2'], []], 'mixed planners and reviewers; Opus never reviews its own work');
    for (const stage of models) assert.equal(new Set(stage.parallel.map(node => node.vendor)).size, stage.parallel.length, `each parallel group mixes vendors: ${JSON.stringify(stage.parallel)}`);
    assert.ok((await loop.locator('[inert]').innerText()).includes('Fable 5.2, GPT-6.2 Astra and Gemini 4 Neon'), 'the prompt names the same planners');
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
    assert.equal(await sections.nth(5).getByText('Update', { exact: true }).count(), 1, 'a template ahead of its copy offers Update');
    assert.equal(await sections.nth(5).getByText('Reset', { exact: true }).count(), 1, 'an edited copy offers Reset');
    assert.equal(await sections.nth(5).locator('[inert]').first().getByText('Engineering', { exact: true }).count(), 4, 'categorized agents get the category nav, as in the product');
    const cli = sections.nth(6);
    for (const group of ['project-agents', 'skills', 'prompts']) assert.equal(await cli.getByText(`convoy ${group} --help`, { exact: true }).count(), 1, `the CLI lists convoy ${group}`);
    for (const tool of ['load_skill', 'install_skill', 'create_project_agent']) assert.equal(await cli.getByText(tool, { exact: true }).count(), 1, `the MCP list has ${tool}`);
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

    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'mocks crop inside the page at 390px');
    const frame = await stage.locator('[inert]').boundingBox(), menuRow = await stage.getByText('/review-webhooks', { exact: true }).boundingBox();
    assert.ok(menuRow.x >= 0 && menuRow.x + menuRow.width <= 390 && menuRow.y + menuRow.height <= frame.y + frame.height, 'at 390 the / menu is in frame');
    assert.ok(await skillFade(), 'at 390 a SKILL.md step sits above the fade');
    assert.ok(await stageRows() < 3, 'at 390 the planners wrap side by side');
    const clipped = await diagram.locator('[data-node], [data-node] *, [data-loop] *').evaluateAll(all => all.filter(el => { const box = el.getBoundingClientRect(); return box.left < 0 || box.right > 390 || el.scrollWidth > el.clientWidth + 1; }).map(el => el.textContent));
    assert.deepEqual(clipped, [], 'at 390 every node reads whole');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
