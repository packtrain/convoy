import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import test from 'node:test';

// Run after the landing build; reads prerendered output without a server. Contract: docs/specs/landing-seo.md.
const app = new URL('../.next/server/app/', import.meta.url);
const read = path => readFile(new URL(path, app), 'utf8');
const home = 'https://convoy.build/';
const defaultRepo = 'https://github.com/packtrain/convoy';
const meta = (html, key) => html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`))?.[1];
const crawlerFile = async prefix => read((await readdir(app)).find(name => name.startsWith(prefix) && name.endsWith('.body')));

test('homepage has canonical, social and theme metadata with absolute URLs', async () => {
  const html = await read('index.html');
  assert.equal(new URL(html.match(/<link rel="canonical" href="([^"]+)"/)?.[1]).href, home);
  assert.equal(new URL(meta(html, 'og:url')).href, home);
  assert.equal(meta(html, 'og:type'), 'website');
  assert.equal(meta(html, 'og:site_name'), 'Convoy');
  assert.equal(meta(html, 'og:locale'), 'en_US');
  assert.equal(meta(html, 'og:title'), meta(html, 'twitter:title'));
  assert.equal(meta(html, 'og:description'), meta(html, 'twitter:description'));
  assert.equal(new URL(meta(html, 'og:image')).pathname, '/opengraph-image.png');
  assert.ok(meta(html, 'og:image').startsWith('https://convoy.build/'));
  assert.equal(meta(html, 'og:image:width'), '1200');
  assert.equal(meta(html, 'og:image:height'), '630');
  assert.match(meta(html, 'og:image:alt') ?? '', /^Convoy: \S.*\.$/, 'alt text has no stray whitespace');
  assert.equal(meta(html, 'twitter:card'), 'summary_large_image');
  assert.equal(new URL(meta(html, 'twitter:image')).href, new URL('/opengraph-image.png', home).href);
  assert.equal(meta(html, 'theme-color'), '#08080d');
  for (const icon of ['rel="icon"', 'rel="apple-touch-icon"', 'rel="manifest"']) assert.ok(html.includes(icon), icon);
  assert.equal(html.match(/<h1[\s>]/g)?.length, 1, 'one document H1');
  assert.equal(html.match(/<main[\s>]/g)?.length, 1, 'one main landmark');
});

test('title and description carry the category term and the runtime names', async () => {
  const html = await read('index.html');
  assert.equal(html.match(/<title>([^<]*)<\/title>/)?.[1], 'Convoy | The open-source workspace for AI coding agents');
  const description = meta(html, 'description');
  for (const runtime of ['Claude Code', 'Codex', 'OpenCode', 'Cursor', 'Antigravity', 'GitHub Copilot']) assert.ok(description.includes(runtime), runtime);
  assert.ok(description.length <= 160, `description is ${description.length} characters`);
});

test('homepage copy uses searched terms', async () => {
  const text = (await read('index.html')).replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ');
  for (const term of [/web UI/, /Control it remotely/, /Self-host Convoy/]) assert.match(text, term);
});

test('homepage JSON-LD describes the website and cannot close its script', async () => {
  const html = await read('index.html');
  const scripts = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map(m => m[1]);
  assert.equal(scripts.length, 1);
  assert.doesNotMatch(scripts[0], /</);
  assert.deepEqual(JSON.parse(scripts[0]), { '@context': 'https://schema.org', '@type': 'WebSite', name: 'Convoy', url: home });
});

test('homepage loads the Google tag with the production measurement ID', async () => {
  const html = await read('index.html');
  assert.ok(html.includes('https://www.googletagmanager.com/gtag/js?id=G-HYJXB4GMHZ'), 'gtag.js script');
  assert.match(html, /gtag\('config', ?'G-HYJXB4GMHZ'\)/);
});

// The homepage canonical test reads index.html only; the changelog has its own URL and title.
test('changelog has its canonical, one h1 and main, and entries newest first linking to their pages', async () => {
  const html = await read('changelog.html');
  assert.equal(new URL(html.match(/<link rel="canonical" href="([^"]+)"/)?.[1]).href, `${home}changelog`);
  assert.equal(html.match(/<title>([^<]*)<\/title>/)?.[1], 'Changelog | Convoy');
  assert.equal(html.match(/<h1[\s>]/g)?.length, 1, 'one document H1');
  assert.equal(html.match(/<main[\s>]/g)?.length, 1, 'one main landmark');
  const ids = [...html.matchAll(/<article id="(\d{4}-\d{2}-\d{2})"/g)].map(m => m[1]);
  assert.ok(ids.length > 0 && ids.length <= 10, `${ids.length} entries on the first page`);
  assert.deepEqual(ids, [...ids].sort().reverse(), 'newest first');
  for (const id of ids) assert.ok(html.includes(`href="/changelog/${id}"`), `${id} links to its page`);
  assert.match(await read('index.html'), /href="\/changelog"/, 'homepage links the changelog');
});

test('each changelog entry has its own page with canonical, h1 and a way back', async () => {
  const ids = [...(await read('changelog.html')).matchAll(/<article id="(\d{4}-\d{2}-\d{2})"/g)].map(m => m[1]);
  for (const id of ids) {
    const html = await read(`changelog/${id}.html`);
    assert.equal(new URL(html.match(/<link rel="canonical" href="([^"]+)"/)?.[1]).href, `${home}changelog/${id}`, id);
    assert.match(html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '', / \| Convoy changelog$/, id);
    assert.equal(html.match(/<h1[\s>]/g)?.length, 1, `${id}: one H1`);
    assert.match(html, /href="\/changelog"[^>]*>(?:<svg[\s\S]*?<\/svg>)?\s*Back to changelog/, id);
  }
});

test('changelog page 1 redirects to the changelog', async () => {
  const { redirects } = JSON.parse(await readFile(new URL('../.next/routes-manifest.json', import.meta.url), 'utf8'));
  assert.ok(redirects.some(r => r.source === '/changelog/page/1' && r.destination === '/changelog' && r.statusCode === 308));
});

test('robots allows crawling and points at the production sitemap', async () => {
  const robots = await crawlerFile('robots');
  assert.match(robots, /^Allow: \/$/m);
  assert.doesNotMatch(robots, /Disallow/, 'playgrounds and static assets stay crawlable so noindex is read');
  assert.match(robots, /^Sitemap: https:\/\/convoy\.build\/sitemap\.xml$/m);
});

test('sitemap lists the homepage, changelog and entry pages without invented dates', async () => {
  const sitemap = await crawlerFile('sitemap');
  const ids = [...(await read('changelog.html')).matchAll(/<article id="(\d{4}-\d{2}-\d{2})"/g)].map(m => m[1]);
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  assert.deepEqual(locs.slice(0, 2 + ids.length), [home, `${home}changelog`, ...ids.map(id => `${home}changelog/${id}`)]);
  assert.ok(!locs.some(loc => loc.includes('/changelog/page/')), 'page lists shift as entries arrive, so they stay out');
  assert.doesNotMatch(sitemap, /lastmod|priority|changefreq/);
});

test('every feature page is prerendered, described and in the sitemap', async () => {
  const { featurePages } = await import('../lib/features.ts');
  const locs = [...(await crawlerFile('sitemap')).matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  const menu = (await read('index.html')).includes('data-features-menu');
  assert.equal(featurePages.length, 9);
  assert.equal(menu, true, 'header has the Features menu');
  for (const { slug, title, description } of featurePages) {
    const html = await read(`features/${slug}.html`);
    assert.equal(new URL(html.match(/<link rel="canonical" href="([^"]+)"/)?.[1]).href, `${home}features/${slug}`, slug);
    assert.equal(html.match(/<title>([^<]*)<\/title>/)?.[1], `${title} | Convoy`, slug);
    assert.equal(meta(html, 'description'), description.replace(/'/g, '&#x27;'), slug);
    assert.ok(description.length <= 160, `${slug} description is ${description.length} characters`);
    assert.doesNotMatch(html, /Copy and preview to come/, `${slug} is not a stub`);
    assert.equal(html.match(/<h1[\s>]/g)?.length, 1, `${slug}: one H1`);
    assert.ok(locs.includes(`${home}features/${slug}`), `${slug} is in the sitemap`);
  }
});

// A page that sets its own openGraph drops the inherited file-convention image, so meta() names it again.
test('changelog and feature pages share the same card as the homepage', async () => {
  const { featurePages } = await import('../lib/features.ts');
  const entry = (await read('changelog.html')).match(/<article id="(\d{4}-\d{2}-\d{2})"/)[1];
  const card = new URL('/opengraph-image.png', home).href;
  for (const path of ['changelog', `changelog/${entry}`, ...featurePages.map(({ slug }) => `features/${slug}`)]) {
    const html = await read(`${path}.html`);
    assert.equal(meta(html, 'og:image'), card, `${path} og:image`);
    assert.equal(meta(html, 'og:image:width'), '1200', path);
    assert.equal(meta(html, 'og:image:height'), '630', path);
    assert.match(meta(html, 'og:image:alt') ?? '', /^Convoy: \S.*\.$/, path);
    assert.equal(meta(html, 'twitter:card'), 'summary_large_image', path);
    assert.equal(meta(html, 'twitter:image'), card, `${path} twitter:image`);
  }
});

test('share card is a 1200 × 630 PNG under 200 KB with alt text', async () => {
  const png = await readFile(new URL('opengraph-image.png', import.meta.url));
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  assert.ok(png.length <= 200 * 1024, `share card is ${png.length} bytes`);
  assert.ok((await stat(new URL('opengraph-image.alt.txt', import.meta.url))).size > 10);
});

test('every playground page is noindex and has no homepage canonical', async () => {
  const pages = ['playground.html', ...(await readdir(new URL('playground/', app))).filter(n => n.endsWith('.html')).map(n => `playground/${n}`)];
  for (const page of pages) {
    const html = await read(page);
    assert.equal(meta(html, 'robots'), 'noindex, nofollow', page);
    assert.doesNotMatch(html, /rel="canonical"/, page);
  }
});

test('missing pages return 404', async () => {
  assert.equal(JSON.parse(await read('_not-found.meta')).status, 404);
});

test('every repository link uses the configured repository URL', async () => {
  const html = await read('index.html');
  const links = [...html.matchAll(/href="(https:\/\/github\.com[^"]*)"/g)].map(m => m[1]);
  assert.equal(links.length, 5, 'header, hero, self-hosting, closing CTA and footer');
  for (const link of links) assert.equal(link, defaultRepo);
  assert.match(html, />packtrain\/convoy</, 'self-hosting label names the repository');
  assert.match(html, /href="https:\/\/docs\.convoy\.build\/docs"/, 'footer links the docs index, not the redirecting root');
  assert.match(html, /href="https:\/\/docs\.convoy\.build\/docs\/deployment"[^>]*>How to self-host/, 'self-hosting section links the deployment guide');
});

test('footer links GitHub and the community channels, each with its icon', async () => {
  const html = await read('index.html');
  const footer = html.slice(html.indexOf('<footer'));
  for (const url of [defaultRepo, 'https://discord.gg/ZQqHPae46S', 'https://x.com/convoybuild', 'https://www.youtube.com/@useconvoy']) {
    assert.match(footer, new RegExp(`href="${url}"[^>]*><svg`), url);
  }
});

test('LANDING_REPO_URL overrides the repository and blank falls back to the default', async () => {
  const load = async value => {
    process.env.LANDING_REPO_URL = value;
    return (await import(`../lib/copy.ts?repo=${encodeURIComponent(value)}`)).site.repoUrl;
  };
  try {
    assert.equal(await load('https://github.com/example/fork'), 'https://github.com/example/fork');
    assert.equal(await load(' '), defaultRepo);
  } finally { delete process.env.LANDING_REPO_URL; }
});
