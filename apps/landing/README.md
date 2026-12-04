# Convoy Landing

Marketing landing page built with [Next.js](https://nextjs.org).

## Development

```bash
# From root
pnpm landing:dev

# Or from apps/landing
pnpm dev
```

The dev server runs at [https://convoy.localhost](https://convoy.localhost).

## Build

```bash
pnpm landing:build   # or `pnpm build` from apps/landing
```

Set `LANDING_REPO_URL` at build time to point every repository link elsewhere.
Unset or blank falls back to `https://github.com/packtrain/convoy`.

Set `LANDING_FEATURE_PAGES=1` at build time (or for `pnpm dev`) to turn on the
Features menu and the `/features/<slug>` pages. They are stubs for now. Spec:
[docs/specs/landing-feature-pages.md](../../docs/specs/landing-feature-pages.md).

## Tests

Run these after a build. They read `.next` output and need Playwright Chromium.

```bash
pnpm test:seo                                # metadata, crawler files, share card, repo links
node --test app/page.test.mjs lib/copy.test.mjs components/product-preview/*.test.mjs
node --test components/features-menu.test.mjs  # needs a LANDING_FEATURE_PAGES=1 build, skips otherwise
```

SEO contract: [docs/specs/landing-seo.md](../../docs/specs/landing-seo.md).
