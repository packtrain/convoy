# Build context is the repo root (see docker-compose.yml).
# ponytail: full workspace node_modules (~large);
# switch to `output: "standalone"` if image size matters.
# `deps` runs the upgrade check and each upgrade stop's deploy (docs/specs/automatic-migrations.md#the-walk).
FROM node:22-alpine AS deps

RUN corepack enable
WORKDIR /app

COPY . .
# apps/web imports source files from apps/cli; their imports resolve from apps/cli/node_modules.
# The store lives in a BuildKit cache, so each stop's install reuses the packages of the last one.
RUN --mount=type=cache,id=convoy-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store --filter @convoy/web... --filter @useconvoy/cli

FROM deps

ARG NEXT_PUBLIC_CONVEX_URL
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_APP_ENV=production
# clerk | convex — the auth mode is baked into the bundle; switching
# modes requires rebuilding this image.
ARG NEXT_PUBLIC_AUTH_MODE=convex
ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_CLERK_SIGN_IN_URL=/auth/sign-in
ARG NEXT_PUBLIC_CLERK_SIGN_UP_URL=/auth/sign-up
ARG NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL=/auth/callback
ARG NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL=/auth/callback
# The checkout's commit; start.sh passes it, since .git stays out of the image.
ARG NEXT_PUBLIC_APP_BUILD_ID=development
# Tells the backend version screen to show Docker commands; Vercel builds never set it.
ARG NEXT_PUBLIC_CONVOY_INSTALL=docker
ENV NEXT_PUBLIC_APP_BUILD_ID=$NEXT_PUBLIC_APP_BUILD_ID \
    NEXT_PUBLIC_CONVOY_INSTALL=$NEXT_PUBLIC_CONVOY_INSTALL \
    NEXT_PUBLIC_CONVEX_URL=$NEXT_PUBLIC_CONVEX_URL \
    NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_PUBLIC_APP_ENV=$NEXT_PUBLIC_APP_ENV \
    NEXT_PUBLIC_AUTH_MODE=$NEXT_PUBLIC_AUTH_MODE \
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY \
    NEXT_PUBLIC_CLERK_SIGN_IN_URL=$NEXT_PUBLIC_CLERK_SIGN_IN_URL \
    NEXT_PUBLIC_CLERK_SIGN_UP_URL=$NEXT_PUBLIC_CLERK_SIGN_UP_URL \
    NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL=$NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL \
    NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL=$NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL

RUN pnpm --filter @convoy/web run build && rm -rf apps/web/.next/cache

ENV NODE_ENV=production
EXPOSE 3000
CMD ["pnpm", "--filter", "@convoy/web", "start"]
