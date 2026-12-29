#!/usr/bin/env bash
# One-command self-hosted Convoy: Convex backend + dashboard + web app.
# Only prerequisite: Docker (with Compose). convex mode needs no other
# accounts; clerk mode needs a free Clerk application.
# Safe to re-run — every step is idempotent.
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

command -v docker >/dev/null || { echo "Docker is required: https://docs.docker.com/get-docker/"; exit 1; }

# --- .env bootstrap -------------------------------------------------------
if [ ! -f .env ]; then
  cp .env.example .env
fi

kv_get() { [ -f "$1" ] && sed -n "s/^$2=//p" "$1" | head -1 || true; }
# Values may contain any character (the admin key has "|"), so replace by
# filtering the old line out and appending instead of sed substitution.
kv_set() {
  { grep -v "^$2=" "$1" 2>/dev/null || true; printf '%s=%s\n' "$2" "$3"; } > "$1.tmp"
  mv "$1.tmp" "$1"
}
env_get() { kv_get .env "$1"; }
env_set() { kv_set .env "$1" "$2"; }

if [ -z "$(env_get INSTANCE_SECRET)" ]; then
  env_set INSTANCE_SECRET "$(openssl rand -hex 32)"
fi
# Signs the context that credits an agent's writes to its thread (docs/specs/agent-attribution.md).
if [ -z "$(env_get THREAD_CONTEXT_SECRET)" ]; then
  env_set THREAD_CONTEXT_SECRET "$(openssl rand -hex 32)"
fi

# --- Auth mode --------------------------------------------------------------
AUTH_MODE="$(env_get AUTH_MODE)"
# The demo mode is gone (docs/specs/auth-adapters.md#former-demo-installs).
CLAIM_EMAIL=""
if [ "$AUTH_MODE" = "local-demo" ]; then
  say "Local demo mode has been removed. Switching this install to convex mode."
  AUTH_MODE=convex
  env_set AUTH_MODE "$AUTH_MODE"
  # Cleared once the claim succeeds or is skipped, so a run that fails first asks again.
  env_set DEMO_CLAIM_PENDING 1
fi
if [ -n "$(env_get DEMO_CLAIM_PENDING)" ]; then
  echo "Give the demo user an email and password: that account keeps its"
  echo "organizations, tasks, API keys and CLI logins. Leave the email empty to"
  echo "skip; self-hosted/README.md shows how to do it later."
  read -r -p "Email: " CLAIM_EMAIL
  if [ -n "$CLAIM_EMAIL" ]; then
    read -r -s -p "Password (at least 8 characters): " CLAIM_PASSWORD; echo
  else
    env_set DEMO_CLAIM_PENDING ""
  fi
fi
if [ -z "$AUTH_MODE" ]; then
  say "Choose an authentication mode:"
  echo "  convex — accounts with email and password, no outside service."
  echo "  clerk  — accounts through https://clerk.com (free tier is fine)."
  echo
  echo "Choose before the first user signs up: accounts do not move to another mode."
  while :; do
    read -r -p "Auth mode [convex/clerk] (convex): " AUTH_MODE
    case "${AUTH_MODE:=convex}" in
      convex | clerk) break ;;
      *) echo "Type convex or clerk." ;;
    esac
  done
  env_set AUTH_MODE "$AUTH_MODE"
fi
case "$AUTH_MODE" in
  convex | clerk) ;;
  *) echo "AUTH_MODE in .env must be convex or clerk, not \"$AUTH_MODE\"."; exit 1 ;;
esac

if [ "$AUTH_MODE" = "convex" ] && [ -z "$(env_get AUTH_EMAIL_VERIFICATION)" ]; then
  say "Convex Auth can email a link that confirms each new address (needs https://resend.com)."
  echo "Leave the key empty to skip email: sign-up then checks no mailbox, so keep"
  echo "the instance off the public internet."
  echo
  read -r -p "RESEND_API_KEY (re_..., empty for none): " RESEND_KEY
  if [ -n "$RESEND_KEY" ]; then
    read -r -p "EMAIL_FROM, on a domain verified in Resend (Convoy <noreply@example.com>): " FROM
    [ -n "$FROM" ] || { echo "EMAIL_FROM is required with a Resend key."; exit 1; }
    env_set RESEND_API_KEY "$RESEND_KEY"
    env_set EMAIL_FROM "$FROM"
    env_set AUTH_EMAIL_VERIFICATION required
  else
    env_set AUTH_EMAIL_VERIFICATION off
  fi
fi

ISSUER=""
if [ "$AUTH_MODE" = "clerk" ]; then
  if [ -z "$(env_get NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY)" ] || [ -z "$(env_get CLERK_SECRET_KEY)" ]; then
    say "Convoy uses Clerk for authentication (free tier is fine)."
    echo "1. Create an application at https://dashboard.clerk.com"
    echo "2. In the app: Configure -> JWT templates -> New template -> Convex (name must stay \"convex\")"
    echo "3. Copy both API keys from Configure -> API keys"
    echo
    read -r -p "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY (pk_...): " PK
    read -r -p "CLERK_SECRET_KEY (sk_...): " SK
    [ -n "$PK" ] && [ -n "$SK" ] || { echo "Both keys are required."; exit 1; }
    env_set NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY "$PK"
    env_set CLERK_SECRET_KEY "$SK"
  fi

  # Clerk's publishable key encodes the frontend API domain in base64.
  derive_issuer() {
    local body pad
    body=$(printf %s "$1" | sed -E 's/^pk_(test|live)_//')
    pad=$(( (4 - ${#body} % 4) % 4 ))
    while [ "$pad" -gt 0 ]; do body="$body="; pad=$((pad - 1)); done
    printf %s "$body" | base64 -d 2>/dev/null | tr -d '$' || true
  }

  ISSUER="$(env_get CLERK_JWT_ISSUER_DOMAIN)"
  if [ -z "$ISSUER" ]; then
    DOMAIN="$(derive_issuer "$(env_get NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY)")"
    if [ -n "$DOMAIN" ]; then
      ISSUER="https://$DOMAIN"
    else
      read -r -p "Clerk JWT issuer domain (https://...clerk.accounts.dev): " ISSUER
    fi
    env_set CLERK_JWT_ISSUER_DOMAIN "$ISSUER"
  fi
fi

# Runs auth:claimDemoUser in the web image; values travel as env vars to avoid quoting.
claim_demo_user() {
  docker compose run --rm --no-deps \
    -e CONVEX_SELF_HOSTED_URL=http://backend:3210 \
    -e CONVEX_SELF_HOSTED_ADMIN_KEY="$(env_get CONVEX_SELF_HOSTED_ADMIN_KEY)" \
    -e CLAIM_EMAIL="$1" -e CLAIM_PASSWORD="$2" \
    -w /app/apps/web web sh -c 'npx convex run auth:claimDemoUser \
      "$(node -e "console.log(JSON.stringify({ email: process.env.CLAIM_EMAIL, password: process.env.CLAIM_PASSWORD }))")"'
}

# --- Convex backend + dashboard -------------------------------------------
say "Starting Convex backend and dashboard..."
docker compose up -d backend dashboard

if [ -z "$(env_get CONVEX_SELF_HOSTED_ADMIN_KEY)" ]; then
  ADMIN_KEY="$(docker compose exec backend ./generate_admin_key.sh | tail -1 | tr -d '[:space:]')"
  env_set CONVEX_SELF_HOSTED_ADMIN_KEY "$ADMIN_KEY"
fi
ADMIN_KEY="$(env_get CONVEX_SELF_HOSTED_ADMIN_KEY)"

# --- Upgrade check, then the web image -------------------------------------
# The upgrade image is the web image's install stage: it can check and deploy without the Next build.
say "Building the upgrade tools image..."
docker compose --profile upgrade build upgrade

# Runs a shell command in apps/web of the upgrade image, against the backend.
# Arguments before the command are `docker compose run` flags. CONVOY_UPGRADE_IMAGE picks a stop's build.
in_upgrade() {
  local n=$#
  docker compose run --rm --no-deps -T "${@:1:n-1}" upgrade sh -c "${!n}"
}

# Prints its lines in a box.
box() {
  local line width=0 rule
  for line in "$@"; do [ "${#line}" -gt "$width" ] && width=${#line}; done
  rule="$(printf '%*s' $((width + 2)) '' | sed 's/ /─/g')"
  printf '\n┌%s┐\n' "$rule"
  for line in "$@"; do printf '│ %-*s │\n' "$width" "$line"; done
  printf '└%s┘\n' "$rule"
}

# Before anything changes on the backend (docs/specs/automatic-migrations.md#the-gate).
say "Checking upgrade stops..."
GATE=0
PENDING="$(in_upgrade 'node scripts/convexDeploy.mjs --check-upgrade-stops')" || GATE=$?
if [ "$GATE" -ne 0 ] && [ "$GATE" -ne 10 ]; then
  echo "The upgrade check failed, so nothing was deployed. Fix the cause above and run this again."
  exit 1
fi
# Encrypts stored service credentials, so the backend's own key is never replaced (docs/specs/connectors.md#the-encryption-key).
if ! BACKEND_KEYS="$(in_upgrade 'npx convex env get CONNECTOR_KEYS' | tr -d '\r\n')"; then
  echo "Could not read CONNECTOR_KEYS from the backend, so nothing was deployed. Fix the cause above and run this again."
  exit 1
fi
NEW_CONNECTOR_KEYS=""
if [ -z "$BACKEND_KEYS" ]; then
  [ -n "$(env_get CONNECTOR_KEYS)" ] || env_set CONNECTOR_KEYS "{\"v1\":\"$(openssl rand -base64 32)\"}"
  NEW_CONNECTOR_KEYS="$(env_get CONNECTOR_KEYS)"
elif [ -z "$(env_get CONNECTOR_KEYS)" ]; then
  env_set CONNECTOR_KEYS "$BACKEND_KEYS"
elif [ "$(env_get CONNECTOR_KEYS)" != "$BACKEND_KEYS" ]; then
  echo "CONNECTOR_KEYS in .env differs from the backend's. The backend keeps its own, and .env stays as it is."
  echo "See https://docs.convoy.build/docs/deployment/connections#change-the-encryption-key"
fi

# `<id> <commit>` lines from the gate.
STOP_IDS=() STOP_SHAS=()
while read -r id sha; do
  [ -z "$id" ] || { STOP_IDS+=("$id"); STOP_SHAS+=("$sha"); }
done <<< "$PENDING"

# The commands that deploy the stops by hand, from the repository root.
manual_steps() {
  # The branch, or the commit of a detached checkout, quoted so the line pastes safely.
  local back id lines
  back="$(git symbolic-ref --short -q HEAD 2>/dev/null || git rev-parse HEAD 2>/dev/null || true)"
  lines=("This install skipped upgrade stops. Nothing was deployed." "" "From the repository root, deploy each stop in order, then this version:" "" "  git fetch --tags origin")
  for id in "${STOP_IDS[@]}"; do lines+=("  git checkout $(printf %q "$id") && ./self-hosted/start.sh"); done
  [ -z "$back" ] || lines+=("  git checkout $(printf %q "$back") && ./self-hosted/start.sh")
  lines+=("" "See https://docs.convoy.build/docs/operations/upgrading#upgrade-stops")
  box "${lines[@]}"
}

# --- The walk: deploy each pending stop from here (docs/specs/automatic-migrations.md#the-walk) ---
# State outside the checkout, one directory per deployment: lock, progress, backups.
STATE_DIR="${CONVOY_UPGRADE_DIR:-$HOME/.convoy/upgrade}/${COMPOSE_PROJECT_NAME:-convoy}"
WALK_FILE="$STATE_DIR/walk"
MAINTENANCE="${COMPOSE_PROJECT_NAME:-convoy}-upgrading"
LOCKED="" WEB_STOPPED="" MAINTENANCE_UP="" TMP_ROOT=""

cleanup() {
  local status=$?
  [ -z "$MAINTENANCE_UP" ] || docker rm -f "$MAINTENANCE" >/dev/null 2>&1 || true
  [ -z "$TMP_ROOT" ] || rm -rf "$TMP_ROOT"
  if [ -n "$WEB_STOPPED" ]; then
    echo "Starting the previous web app again. Run ./start.sh to resume the upgrade."
    docker compose start web || true
  fi
  [ -z "$LOCKED" ] || rm -rf "$STATE_DIR/lock"
  exit "$status"
}

take_lock() {
  local pid
  (umask 077; mkdir -p "$STATE_DIR")
  if ! mkdir "$STATE_DIR/lock" 2>/dev/null; then
    pid="$(cat "$STATE_DIR/lock/pid" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      echo "Another start.sh (pid $pid) is upgrading this install. Wait for it to finish."
      exit 1
    fi
    # The run that held it is gone; take it over.
  fi
  echo $$ > "$STATE_DIR/lock/pid"
  LOCKED=1
}

# Checks what the walk needs and asks for consent. Exits 10 with the manual steps when it can't or may not walk.
plan_walk() {
  local i id sha missing=() warnings=() vars yes=""
  if ! git rev-parse --git-dir >/dev/null 2>&1; then
    echo "This install is not a git checkout, so start.sh can't deploy the stops itself."
    manual_steps; exit 10
  fi
  for i in "${!STOP_IDS[@]}"; do
    sha="${STOP_SHAS[$i]}"
    git cat-file -e "$sha^{commit}" 2>/dev/null || git fetch --quiet origin "$sha" 2>/dev/null || missing+=("${STOP_IDS[$i]}")
    git merge-base --is-ancestor "$sha" HEAD 2>/dev/null ||
      warnings+=("This checkout doesn't contain ${STOP_IDS[$i]}. It deploys that stop as published, without" "your changes. To keep them, merge each stop's commit and deploy it by hand.")
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    echo "Neither this checkout nor origin has the commit of ${missing[*]}."
    manual_steps; exit 10
  fi
  [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" != true ] ||
    warnings+=("This is a shallow clone: the check that a stop never replaces newer code may miss.")
  [ -z "$(git status --porcelain -- ../apps/web/convex 2>/dev/null)" ] ||
    warnings+=("apps/web/convex has uncommitted changes. The stops deploy without them, this version with them.")

  take_lock
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  if [ -n "$(kv_get "$WALK_FILE" backup)" ]; then
    echo "Resuming the upgrade that stopped at: $(kv_get "$WALK_FILE" phase)"
  else
    # What the backend ran before the walk, for the restore steps and the ancestry check.
    vars="$(in_upgrade 'npx convex env list')"
    rm -f "$WALK_FILE"
    kv_set "$WALK_FILE" old_sha "$(printf '%s\n' "$vars" | sed -n 's/^CONVOY_BACKEND_BUILD_ID=//p')"
    kv_set "$WALK_FILE" old_marker "$(printf '%s\n' "$vars" | sed -n 's/^CONVOY_UPGRADE_STOP=//p')"
    kv_set "$WALK_FILE" deployed "$(kv_get "$WALK_FILE" old_sha)"
  fi

  local lines=("This install skipped upgrade stops. start.sh can deploy them now:" ""
    "  1. Back up the backend to $STATE_DIR." "  2. Deploy each stop and wait for its data migrations:")
  for i in "${!STOP_IDS[@]}"; do lines+=("       ${STOP_IDS[$i]}  ${STOP_SHAS[$i]:0:12}"); done
  lines+=("  3. Deploy this version." "" "The web UI is offline until it finishes. CLI workers keep running.")
  [ "${#warnings[@]}" -eq 0 ] || lines+=("" "${warnings[@]}")
  box "${lines[@]}"

  if [ "${CONVOY_UPGRADE:-}" = yes ]; then
    yes=1
  elif [ -t 0 ]; then
    read -r -p "Upgrade now? [y/N] " yes
    case "$yes" in y | Y | yes) yes=1 ;; *) yes="" ;; esac
  else
    echo "No terminal to ask. Run with CONVOY_UPGRADE=yes to upgrade, or deploy the stops by hand:"
  fi
  [ -n "$yes" ] || { manual_steps; exit 10; }
}

# Builds each stop's upgrade image from `git archive`, before the downtime. The checkout never moves.
build_stops() {
  local i
  TMP_ROOT="$(mktemp -d)"
  for i in "${!STOP_IDS[@]}"; do
    say "Building upgrade stop ${STOP_IDS[$i]}..."
    mkdir "$TMP_ROOT/$i"
    # From the root: run in self-hosted/, git archive would pack only that directory.
    git -C "$(git rev-parse --show-toplevel)" archive "${STOP_SHAS[$i]}" | tar -x -C "$TMP_ROOT/$i"
    DOCKER_BUILDKIT=1 docker build --target deps -f "$PWD/web.Dockerfile" -t "convoy-upgrade:${STOP_IDS[$i]}" "$TMP_ROOT/$i"
  done
}

# Backs up the backend once per walk; a resumed walk keeps the first backup.
backup() {
  local dir
  dir="$(kv_get "$WALK_FILE" backup)"
  if [ -n "$dir" ]; then
    echo "Keeping the backup from the first try: $dir"
    return
  fi
  dir="$STATE_DIR/backup-$(date -u +%Y%m%dT%H%M%SZ)"
  (umask 077; mkdir -p "$dir")
  if [ -z "$(env_get DATABASE_URL)" ]; then
    say "Backing up the backend's data volume to $dir..."
    docker compose stop backend
    if ! docker compose run --rm --no-deps -T -v "$dir:/backup" --entrypoint sh backend -c \
      'tar -czf /backup/convex_data.tar.gz -C /convex/data . && tar -tzf /backup/convex_data.tar.gz >/dev/null'; then
      docker compose up -d --wait backend
      echo "The backup failed, so nothing was deployed."
      return 1
    fi
    docker compose up -d --wait backend
  else
    say "Exporting the backend's data and files to $dir..."
    in_upgrade -v "$dir:/backup" 'npx convex export --include-file-storage --path /backup/convex-export.zip && unzip -l /backup/convex-export.zip >/dev/null' ||
      { echo "The backup failed, so nothing was deployed."; return 1; }
  fi
  write_restore_steps "$dir"
  kv_set "$WALK_FILE" backup "$dir"
}

write_restore_steps() {
  local dir="$1" old_sha old_marker checkout marker_step
  old_sha="$(kv_get "$WALK_FILE" old_sha)"
  old_marker="$(kv_get "$WALK_FILE" old_marker)"
  checkout="git -C .. checkout ${old_sha:-<the commit you ran before>} && ./start.sh"
  {
    echo "Backup taken $(date -u) before upgrade stops ${STOP_IDS[*]}."
    echo "The backend ran commit ${old_sha:-unknown}, CONVOY_UPGRADE_STOP=${old_marker:-unset}."
    echo
    echo "To restore it, from $PWD:"
    echo
    if [ -z "$(env_get DATABASE_URL)" ]; then
      echo "# The archive is the whole data volume: data, files, functions, schema and"
      echo "# environment variables, so CONVOY_UPGRADE_STOP comes back as it was."
      echo "docker compose stop web backend"
      echo "docker compose run --rm --no-deps -v \"$dir:/backup\" --entrypoint sh backend -c 'find /convex/data -mindepth 1 -delete && tar -xzf /backup/convex_data.tar.gz -C /convex/data'"
      echo "docker compose up -d --wait backend"
    else
      # An export carries no environment variables: put the marker back to match the data.
      marker_step="npx convex env remove CONVOY_UPGRADE_STOP"
      [ -z "$old_marker" ] || marker_step="npx convex env set CONVOY_UPGRADE_STOP $old_marker"
      echo "docker compose stop web"
      echo "docker compose run --rm --no-deps -v \"$dir:/backup\" upgrade sh -c 'npx convex import --replace-all -y /backup/convex-export.zip'"
      echo "docker compose run --rm --no-deps upgrade sh -c '$marker_step'"
    fi
    echo "$checkout"
  } > "$dir/RESTORE.txt"
  echo "Backup: $dir. Restore steps: $dir/RESTORE.txt"
  echo "The backend ran commit ${old_sha:-unknown}."
}

# Deploys each pending stop, or finishes it in place, and moves the marker past it.
walk_stops() {
  local i id sha deployed rc
  say "Stopping the web app for the upgrade. CLI workers keep running."
  WEB_STOPPED=1
  docker compose stop web
  docker rm -f "$MAINTENANCE" >/dev/null 2>&1 || true
  MAINTENANCE_UP=1
  docker compose run -d --rm --no-deps --service-ports --name "$MAINTENANCE" web node -e \
    'require("http").createServer((q, s) => { s.writeHead(503, { "Retry-After": "120", "Content-Type": "text/plain" }); s.end("Convoy is upgrading. The web UI is back when it finishes.\n"); }).listen(3000)' >/dev/null
  backup
  for i in "${!STOP_IDS[@]}"; do
    id="${STOP_IDS[$i]}" sha="${STOP_SHAS[$i]}"
    say "Upgrade stop $id..."
    # Reconcile first: code that already lists the stop's migrations only needs them run.
    kv_set "$WALK_FILE" phase "$id: migrations in place"
    rc=0; in_upgrade "node scripts/waitForMigrations.mjs --stop $id" || rc=$?
    if [ "$rc" -eq 3 ]; then
      deployed="$(kv_get "$WALK_FILE" deployed)"
      if [ -n "$deployed" ] && [ "$deployed" != "$sha" ] && git cat-file -e "$deployed^{commit}" 2>/dev/null &&
        git merge-base --is-ancestor "$sha" "$deployed"; then
        echo "The backend runs $deployed, newer than $id, but its code doesn't list that stop's migrations."
        echo "Deploying $id would replace newer code with older, so the upgrade stops here. Please report it:"
        echo "https://github.com/packtrain/convoy/issues"
        return 1
      fi
      kv_set "$WALK_FILE" phase "$id: deploying $sha"
      CONVOY_UPGRADE_IMAGE="convoy-upgrade:$id" in_upgrade -e CONVOY_BACKEND_BUILD_ID="$sha" 'node scripts/convexDeploy.mjs -y' ||
        { echo "Deploying $id failed."; return 1; }
      kv_set "$WALK_FILE" deployed "$sha"
      kv_set "$WALK_FILE" phase "$id: migrations"
      rc=0; in_upgrade "node scripts/waitForMigrations.mjs --stop $id" || rc=$?
    fi
    [ "$rc" -eq 0 ] || { echo "The data migrations of $id did not finish. Fix the cause above, then run ./start.sh to resume."; return 1; }
    in_upgrade "npx convex env set CONVOY_UPGRADE_STOP $id"
  done
  kv_set "$WALK_FILE" phase "this version: deploying"
}

if [ "$GATE" -eq 10 ]; then
  plan_walk
  build_stops
fi

say "Building the web app image (first run takes a few minutes)..."
# .git stays out of the image, so the build ID comes in as an argument.
BUILD_ID="$(git rev-parse HEAD 2>/dev/null || echo development)"
docker compose build --build-arg NEXT_PUBLIC_APP_BUILD_ID="$BUILD_ID" web

# Not `|| walk_stops`: set -e doesn't apply inside a function called from a list.
if [ "$GATE" -eq 10 ]; then walk_stops; fi

say "Deploying Convoy functions and schema to your backend, then starting data migrations..."
# Convex mode sets a placeholder issuer: auth.config.ts always lists Clerk,
# and no Clerk JWT ever arrives. NEXT_PUBLIC_APP_URL comes from the image.
# Values travel as env vars to avoid quoting. Convex rejects empty values, so a
# cleared optional one is removed from the deployment instead.
[ "$AUTH_MODE" = "clerk" ] || ISSUER="https://convex.invalid"
if ! docker compose run --rm --no-deps \
  -e CONVEX_SELF_HOSTED_URL=http://backend:3210 \
  -e CONVEX_SELF_HOSTED_ADMIN_KEY="$ADMIN_KEY" \
  -e AUTH_MODE="$AUTH_MODE" \
  -e CLERK_JWT_ISSUER_DOMAIN="$ISSUER" \
  -e AUTH_GOOGLE_CLIENT_ID="$(env_get AUTH_GOOGLE_CLIENT_ID)" \
  -e AUTH_GOOGLE_CLIENT_SECRET="$(env_get AUTH_GOOGLE_CLIENT_SECRET)" \
  -e AUTH_EMAIL_VERIFICATION="$(env_get AUTH_EMAIL_VERIFICATION)" \
  -e RESEND_API_KEY="$(env_get RESEND_API_KEY)" \
  -e EMAIL_FROM="$(env_get EMAIL_FROM)" \
  -e THREAD_CONTEXT_SECRET="$(env_get THREAD_CONTEXT_SECRET)" \
  -e NEW_CONNECTOR_KEYS="$NEW_CONNECTOR_KEYS" \
  -e CONVOY_BACKEND_BUILD_ID="$BUILD_ID" \
  web sh -c 'cd apps/web && for k in AUTH_MODE CLERK_JWT_ISSUER_DOMAIN NEXT_PUBLIC_APP_URL \
      AUTH_GOOGLE_CLIENT_ID AUTH_GOOGLE_CLIENT_SECRET AUTH_EMAIL_VERIFICATION RESEND_API_KEY EMAIL_FROM THREAD_CONTEXT_SECRET; do
    v="$(printenv "$k")"
    if [ -n "$v" ]; then npx convex env set "$k" "$v"; else npx convex env remove "$k"; fi || exit 1
  done &&
    { [ -z "$NEW_CONNECTOR_KEYS" ] || npx convex env set CONNECTOR_KEYS "$NEW_CONNECTOR_KEYS"; } &&
    node scripts/convexDeploy.mjs -y'; then
  echo
  echo "The deploy failed. If the error above is a schema validation error, the upgrade"
  echo "stop manifest is missing a stop. Please report it: https://github.com/packtrain/convoy/issues"
  exit 1
fi

if [ -n "$CLAIM_EMAIL" ]; then
  say "Giving the demo user its account..."
  claim_demo_user "$CLAIM_EMAIL" "$CLAIM_PASSWORD" && env_set DEMO_CLAIM_PENDING "" ||
    echo "The claim failed. Fix the cause above, then see \"Installs from the removed local demo mode\" in self-hosted/README.md."
fi

say "Starting the web app..."
if [ -n "$MAINTENANCE_UP" ]; then docker rm -f "$MAINTENANCE" >/dev/null; MAINTENANCE_UP=""; fi
docker compose up -d web
WEB_STOPPED=""

say "Waiting for data migrations to finish..."
docker compose run --rm --no-deps \
  -e CONVEX_SELF_HOSTED_URL=http://backend:3210 \
  -e CONVEX_SELF_HOSTED_ADMIN_KEY="$ADMIN_KEY" \
  web sh -c 'cd apps/web && node scripts/waitForMigrations.mjs'
# The upgrade is complete; its backup stays in $STATE_DIR.
rm -f "$WALK_FILE"
for id in ${STOP_IDS[@]+"${STOP_IDS[@]}"}; do docker image rm "convoy-upgrade:$id" >/dev/null 2>&1 || true; done

APP_URL="$(env_get APP_URL)"
say "Convoy is running."
echo "  App:              ${APP_URL:-http://127.0.0.1:3000}"
echo "  Convex dashboard: http://127.0.0.1:6791 (log in with CONVEX_SELF_HOSTED_ADMIN_KEY from self-hosted/.env)"
if [ -n "$(env_get AUTH_GOOGLE_CLIENT_ID)" ] && [ "$(env_get AUTH_GOOGLE_CLIENT_ID)" != "none" ]; then
  echo "  Google redirect:  $(env_get CONVEX_SITE_ORIGIN)/auth/google/callback (register it on the OAuth client)"
fi
if [ "$AUTH_MODE" = "convex" ] && [ "$(env_get AUTH_EMAIL_VERIFICATION)" = "off" ]; then
  echo
  echo "  NOTE: email verification is off. Anyone who can reach the app can sign"
  echo "  up under any address, so keep it off the public internet."
fi
echo
echo "To stop: docker compose down (add -v to also delete all data)"
