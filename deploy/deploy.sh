#!/bin/bash
# Deploy OpenLevel the same way every time: checks, backups, migration, files, an explicit API restart,
# live probes, and an automatic rollback if anything fails. See deploy/README.md.
#
#   deploy/deploy.sh <rev> [--dry-run] [--force] [--accept-drift] [--skip-tests]
#                          [--migrate <file.sql>|none] [--rollback-sql <file.sql>]
#   deploy/deploy.sh --rollback <TS>
#
# Server details are never in this repo. They come from the environment or from the file named by
# OPENLEVEL_DEPLOY_CONFIG (default ~/.config/openlevel/deploy.env), with no defaults:
#   OPENLEVEL_DEPLOY_HOST   ssh destination (an alias from ~/.ssh/config is best)
#   OPENLEVEL_DEPLOY_DIR    the compose folder on the server (holds app/, dist/, docker-compose.yml)
#   OPENLEVEL_PUBLIC_URL    https://... the live site, probed after the restart
set -Eeuo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(git -C "$HERE/.." rev-parse --show-toplevel)
# The paths the API runs from (tsx server/index.ts). The web app ships as the built dist/, so src/ and the
# build config are never copied to the server; neither are docs, mobile or mcp.
SHIPPED=(server db package.json package-lock.json tsconfig.json)

usage() { sed -n '5,7p' "$0" | sed 's/^# \{0,3\}//' >&2; exit 2; }
die() { echo "stop: $*" >&2; exit 1; }

CONFIG=${OPENLEVEL_DEPLOY_CONFIG:-$HOME/.config/openlevel/deploy.env}
# shellcheck disable=SC1090
[ ! -f "$CONFIG" ] || . "$CONFIG"
for v in OPENLEVEL_DEPLOY_HOST OPENLEVEL_DEPLOY_DIR OPENLEVEL_PUBLIC_URL; do
    [ -n "${!v:-}" ] || die "$v is not set (environment or $CONFIG)"
done
HOST=$OPENLEVEL_DEPLOY_HOST; DIR=$OPENLEVEL_DEPLOY_DIR; URL=${OPENLEVEL_PUBLIC_URL%/}
remote() { ssh -o BatchMode=yes "$HOST" "$@"; }

if [ "${1:-}" = "--rollback" ]; then
    TS=${2:?usage: deploy/deploy.sh --rollback <TS>}
    [[ $TS =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die "TS looks like 20261206T001214Z"
    # Always this checkout's remote.sh, never the copy saved in an old backup, so today's guards apply
    # (a backup from before a guard existed would otherwise roll back over newer deploys).
    remote "bash -s rollback '$DIR' '$TS'" < "$HERE/remote.sh"
    exit $?
fi

REV_ARG=${1:-}; [ -n "$REV_ARG" ] && [ "${REV_ARG#--}" = "$REV_ARG" ] || usage
shift
DRY=0; FORCE=0; ACCEPT_DRIFT=0; SKIP_TESTS=0; MIGRATE=""; ROLLBACK_SQL=""
while [ $# -gt 0 ]; do
    case "$1" in
        --dry-run) DRY=1 ;;
        --force) FORCE=1 ;;
        --accept-drift) ACCEPT_DRIFT=1 ;;
        --skip-tests) SKIP_TESTS=1 ;;
        --migrate) MIGRATE=${2:?--migrate needs a file or none}; shift ;;
        --rollback-sql) ROLLBACK_SQL=${2:?--rollback-sql needs a file}; shift ;;
        *) usage ;;
    esac
    shift
done
[ -z "$MIGRATE" ] || [ "$MIGRATE" = none ] || [ -s "$MIGRATE" ] || die "migration file $MIGRATE not found"
[ -z "$ROLLBACK_SQL" ] || [ -s "$ROLLBACK_SQL" ] || die "rollback file $ROLLBACK_SQL not found"

echo "== 1. which revision"
git -C "$REPO" fetch -q origin
REV=$(git -C "$REPO" rev-parse --verify "$REV_ARG^{commit}")
git -C "$REPO" merge-base --is-ancestor "$REV" origin/master || die "$REV is not on origin/master; only merged master ships"
OLD=$(remote "cut -d' ' -f1 '$DIR/.deployed-revision'")
git -C "$REPO" cat-file -e "$OLD^{commit}" 2>/dev/null || die "the live revision $OLD is not in this clone"
if [ "$OLD" != "$REV" ] && ! git -C "$REPO" merge-base --is-ancestor "$OLD" "$REV"; then
    [ $FORCE = 1 ] || die "$REV is older than or beside live $OLD; that is a rollback, so use --rollback <TS> (or --force)"
fi
echo "live $OLD -> deploying $REV"
git -C "$REPO" log --oneline "$OLD..$REV" | sed 's/^/  /' | head -20

echo "== 2. build and check a clean copy of $REV"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/openlevel-deploy.XXXXXX")
cleanup() { git -C "$REPO" worktree remove --force "$WORK/src" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
git -C "$REPO" worktree add -q --detach "$WORK/src" "$REV"
(
    cd "$WORK/src"
    npm ci --no-audit --no-fund --loglevel=error >"$WORK/npm.log" 2>&1 || { tail -20 "$WORK/npm.log"; exit 1; }
    npm run -s typecheck >"$WORK/typecheck.log" 2>&1 || { tail -30 "$WORK/typecheck.log"; echo "typecheck failed" >&2; exit 1; }
    echo "typecheck: ok"
    npx vite build >"$WORK/build.log" 2>&1 || { tail -30 "$WORK/build.log"; echo "build failed" >&2; exit 1; }
    [ -s dist/index.html ] || { echo "build made no dist/index.html" >&2; exit 1; }
    echo "build: ok"
    if [ $SKIP_TESTS = 1 ]; then
        echo "tests: skipped (--skip-tests)"
    else
        npx vitest run >"$WORK/test.log" 2>&1 || { grep -E 'FAIL|Test Files|Tests ' "$WORK/test.log" | tail -20; echo "tests failed" >&2; exit 1; }
        echo "tests: $(grep -E '^ *Tests ' "$WORK/test.log" | tail -1 | sed 's/^ *//')"
    fi
)

echo "== 3. stage it on the server"
TS=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$WORK/stage"
git -C "$REPO" -c core.autocrlf=false archive --format=tar -o "$WORK/stage/rev.tar" "$REV" -- "${SHIPPED[@]}"
git -C "$REPO" -c core.autocrlf=false archive --format=tar -o "$WORK/stage/old.tar" "$OLD" -- "${SHIPPED[@]}"
tar -czf "$WORK/stage/dist.tar.gz" -C "$WORK/src/dist" .
cp "$HERE/remote.sh" "$WORK/stage/remote.sh"
[ -z "$MIGRATE" ] || [ "$MIGRATE" = none ] || cp "$MIGRATE" "$WORK/stage/migrate.sql"
[ -z "$ROLLBACK_SQL" ] || cp "$ROLLBACK_SQL" "$WORK/stage/rollback.sql"
MIGRATE_META=""; [ -z "$MIGRATE" ] || { [ "$MIGRATE" = none ] && MIGRATE_META=none || MIGRATE_META=migrate.sql; }
{
    printf 'REV=%q\nOLD=%q\nTS=%q\nPUBLIC_URL=%q\n' "$REV" "$OLD" "$TS" "$URL"
    printf 'FORCE=%q\nACCEPT_DRIFT=%q\nMIGRATE=%q\n' "$FORCE" "$ACCEPT_DRIFT" "$MIGRATE_META"
} > "$WORK/stage/meta.env"
STAGE=$DIR/_staging/deploy-$TS
(cd "$WORK/stage" && tar -cf - .) | remote "mkdir -p '$STAGE' && chmod 700 '$STAGE' && tar -xf - -C '$STAGE' --no-same-owner"

if [ $DRY = 1 ]; then
    echo "== 4. plan (dry run: nothing on the server changes)"
    set +e; remote "bash '$STAGE/remote.sh' plan '$DIR' '$STAGE'; rc=\$?; rm -rf '$STAGE'; exit \$rc"; rc=$?; set -e
    [ $rc = 3 ] && exit 0
    exit $rc
fi

echo "== 4. deploy"
# The apply runs detached on the server, so a dropped connection or a closed laptop cannot stop it
# halfway; this end only follows its log. Its log stays in the stage folder if it fails.
set +e
remote "setsid nohup bash '$STAGE/remote.sh' apply '$DIR' '$STAGE' > '$STAGE/apply.log' 2>&1 < /dev/null &
    pid=\$!; tail --pid=\$pid -n +1 -f '$STAGE/apply.log'; wait \$pid"
rc=$?
set -e
case $rc in
    0) echo "done. Roll back with: deploy/deploy.sh --rollback $TS"; remote "rm -rf '$STAGE'" ;;
    3) echo "nothing to deploy; the live revision is now recorded as $REV"; remote "rm -rf '$STAGE'"; exit 0 ;;
    *) echo "deploy did not complete (exit $rc); see above. The stage stays at $STAGE for a look." >&2; exit $rc ;;
esac
