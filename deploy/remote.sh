#!/bin/bash
# OpenLevel's server-side deploy step. deploy/deploy.sh uploads a stage folder and runs this over ssh;
# nothing here is run by hand except `rollback`.
#
#   remote.sh plan     <dir> <stage>   compare the stage with the live app, print the change set, change nothing
#   remote.sh apply    <dir> <stage>   backups, migration, files, explicit restart, probes; rolls back on failure
#   remote.sh rollback <dir> <TS>      put back everything deploy <TS> replaced, restart, probe
#                                      (only the deploy that is live now; roll back newer ones first)
#
# <dir> is the OpenLevel compose folder (app/, dist/, docker-compose.yml, .deployed-revision).
# The stage holds rev.tar and old.tar (the shipped paths at the new and the live revision), dist.tar.gz,
# meta.env, and optionally migrate.sql and rollback.sql.
set -Eeuo pipefail

CMD=${1:?usage: remote.sh plan|apply|rollback <dir> <stage|TS>}
DIR=${2:?compose folder}
ARG=${3:?stage folder or TS}
APP=$DIR/app
BK_ROOT=$DIR/backups/deploys
KEEP=10
API=openlevel-api
PG=openlevel-postgres

say() { echo "$*"; }
die() { echo "stop: $*" >&2; exit 1; }
h() { tr -d '\r' < "$1" | sha256sum | cut -d' ' -f1; }   # some live files are CRLF; compare content only

restart_api() {
    local t s started i
    t=$(date +%s)
    docker compose -f "$DIR/docker-compose.yml" restart api >/dev/null 2>&1
    for i in $(seq 1 60); do
        s=$(docker inspect -f '{{.State.Health.Status}}' $API 2>/dev/null || echo missing)
        started=$(date -d "$(docker inspect -f '{{.State.StartedAt}}' $API)" +%s 2>/dev/null || echo 0)
        if [ "$s" = healthy ] && [ "$started" -ge "$t" ]; then
            say "api restarted at $(date -u -d @"$started" +%H:%M:%SZ) and healthy"
            return 0
        fi
        sleep 3
    done
    echo "api not healthy after restart (status $s); last log lines, secrets filtered:" >&2
    docker logs --tail 30 $API 2>&1 | grep -iv -E 'key|token|secret|password|authorization' >&2 || true
    return 1
}

probe() {   # probe <public url>: the API answers through the proxy and the proxy serves the dist on disk
    local url=$1 body want got
    body=$(curl -fsS --max-time 15 "$url/health") || { echo "probe: $url/health did not answer" >&2; return 1; }
    echo "$body" | grep -q '"service":"openlevel"' || { echo "probe: $url/health answered something else" >&2; return 1; }
    want=$(sha256sum < "$DIR/dist/index.html" | cut -d' ' -f1)
    got=$(curl -fsS --max-time 15 "$url/" | sha256sum | cut -d' ' -f1) || { echo "probe: $url/ did not answer" >&2; return 1; }
    [ "$want" = "$got" ] || { echo "probe: $url/ is not the index.html on disk" >&2; return 1; }
    say "probes: $url/health is OpenLevel, $url/ serves the deployed index.html"
}

replace_dist() {   # replace_dist <tar.gz>: in place, because nginx bind-mounts the folder itself
    local tmp
    tmp=$(mktemp -d "$DIR/.dist-new.XXXXXX")
    tar -xzf "$1" -C "$tmp"
    [ -s "$tmp/index.html" ] || { rm -rf "$tmp"; echo "dist archive has no index.html" >&2; return 1; }
    find "$DIR/dist" -mindepth 1 -delete
    cp -a "$tmp/." "$DIR/dist/"
    chmod -R a+rX "$DIR/dist"
    rm -rf "$tmp"
}

rollback() {   # rollback <TS>. Run as its own process so set -e stops it at the first failed step.
    local bk=$BK_ROOT/$1 url
    [ -f "$bk/rev.txt" ] || die "no deploy backup at $bk"
    url=$(cat "$bk/public-url.txt")
    say "== rolling back deploy $1"
    if [ -f "$bk/migrated" ] && [ -f "$bk/rollback.sql" ]; then
        say "running rollback.sql"
        docker exec -i $PG psql -U openlevel -d openlevel -1 -v ON_ERROR_STOP=1 -q < "$bk/rollback.sql"
    fi
    tar -xf "$bk/app-before.tar" -C "$APP"
    while IFS= read -r p; do [ -z "$p" ] || rm -f "$APP/$p"; done < "$bk/added.txt"
    replace_dist "$bk/dist-before.tar.gz"
    cp "$bk/revision-before.txt" "$DIR/.deployed-revision"
    restart_api
    probe "$url"
    if [ -f "$bk/migrated" ]; then
        say "note: the database migration stays applied (additive by rule); a dump from before it is $bk/db.dump"
    fi
    say "rolled back to $(cut -d' ' -f1 "$DIR/.deployed-revision")"
}

plan() {   # writes change.txt add.txt delete.txt drift.txt in $STAGE; sets STOP=1 when the deploy must not go ahead
    local p lh rh oh
    rm -rf "$STAGE/rev" "$STAGE/old"; mkdir -p "$STAGE/rev" "$STAGE/old"
    tar -xf "$STAGE/rev.tar" -C "$STAGE/rev"
    tar -xf "$STAGE/old.tar" -C "$STAGE/old"
    (cd "$STAGE/rev" && find . -type f | sed 's|^\./||' | sort) > "$STAGE/rev.list"
    (cd "$STAGE/old" && find . -type f | sed 's|^\./||' | sort) > "$STAGE/old.list"
    # A broken upload must never read as "everything was deleted".
    grep -qx 'server/index.ts' "$STAGE/rev.list" || die "the new revision's files did not unpack (no server/index.ts)"
    grep -qx 'server/index.ts' "$STAGE/old.list" || die "the live revision's files did not unpack (no server/index.ts)"
    : > "$STAGE/change.txt"; : > "$STAGE/add.txt"; : > "$STAGE/delete.txt"; : > "$STAGE/drift.txt"
    while IFS= read -r p; do
        if [ ! -e "$APP/$p" ]; then
            echo "$p" >> "$STAGE/add.txt"
            [ ! -e "$STAGE/old/$p" ] || echo "$p (in the live revision but missing on the server)" >> "$STAGE/drift.txt"
            continue
        fi
        lh=$(h "$APP/$p"); rh=$(h "$STAGE/rev/$p")
        [ "$lh" != "$rh" ] || continue
        echo "$p" >> "$STAGE/change.txt"
        if [ -e "$STAGE/old/$p" ]; then
            oh=$(h "$STAGE/old/$p")
            [ "$lh" = "$oh" ] || echo "$p (live differs from the live revision)" >> "$STAGE/drift.txt"
        else
            echo "$p (on the server but not in the live revision)" >> "$STAGE/drift.txt"
        fi
    done < "$STAGE/rev.list"
    comm -23 "$STAGE/old.list" "$STAGE/rev.list" | while IFS= read -r p; do
        [ -e "$APP/$p" ] || continue
        echo "$p" >> "$STAGE/delete.txt"
        [ "$(h "$APP/$p")" = "$(h "$STAGE/old/$p")" ] || echo "$p (to delete, but live differs from the live revision)" >> "$STAGE/drift.txt"
    done

    local n_c n_a n_d
    n_c=$(wc -l < "$STAGE/change.txt"); n_a=$(wc -l < "$STAGE/add.txt"); n_d=$(wc -l < "$STAGE/delete.txt")
    say "app files: $n_c changed, $n_a added, $n_d deleted"
    sed 's/^/  changed: /' "$STAGE/change.txt"; sed 's/^/  added:   /' "$STAGE/add.txt"; sed 's/^/  deleted: /' "$STAGE/delete.txt"

    STOP=0
    if [ -s "$STAGE/drift.txt" ]; then
        say "drift: the live app differs from git outside a deploy:"; sed 's/^/  /' "$STAGE/drift.txt"
        if [ "${ACCEPT_DRIFT:-0}" = 1 ]; then say "  accepted (--accept-drift); the backup keeps the live copies"
        else echo "stop: drift; look at it, then rerun with --accept-drift if git is right" >&2; STOP=1; fi
    fi
    if cat "$STAGE/change.txt" "$STAGE/add.txt" "$STAGE/delete.txt" | grep -q '^db/'; then
        if [ -z "${MIGRATE:-}" ]; then
            echo "stop: db/ changed; pass --migrate <file.sql> (run in one transaction) or --migrate none" >&2; STOP=1
        else say "db/ changed; migration: $MIGRATE"; fi
    fi
    if grep -qx -E 'package\.json|package-lock\.json' "$STAGE/change.txt"; then
        if ! python3 - "$APP" "$STAGE/rev" <<'PY'
import json, sys
live, new = sys.argv[1], sys.argv[2]
def deps(root):
    pj = json.load(open(root + "/package.json", encoding="utf-8"))
    lock = json.load(open(root + "/package-lock.json", encoding="utf-8")).get("packages", {})
    return (pj.get("dependencies"), pj.get("devDependencies"),
            {k: v.get("version") for k, v in lock.items()})
sys.exit(0 if deps(live) == deps(new) else 1)
PY
        then
            echo "stop: dependencies changed; that needs npm ci inside the api container, which this script does not do" >&2; STOP=1
        else say "package files changed, dependencies did not"; fi
    fi
}

case "$CMD" in
rollback)
    live_ts=$(cut -d' ' -f2 "$DIR/.deployed-revision" 2>/dev/null || true)
    [ "$live_ts" = "$ARG" ] || die "deploy $ARG is not the live one (live is ${live_ts:-unknown}); roll back the newer deploys first"
    rollback "$ARG"
    ;;
rollback-unrecorded)   # used by a failed apply: the deploy never got recorded as live
    rollback "$ARG"
    ;;
plan|apply)
    STAGE=$ARG
    # shellcheck disable=SC1091
    . "$STAGE/meta.env"   # REV OLD TS PUBLIC_URL FORCE ACCEPT_DRIFT MIGRATE (no secrets)
    if [ "$CMD" = apply ]; then   # held from the plan to the end, so two deploys can never interleave
        exec 9>"$DIR/.deploy.lock"
        flock -n 9 || die "another deploy is running"
    fi
    plan
    [ "$STOP" = 0 ] || exit 1
    n=$(cat "$STAGE/change.txt" "$STAGE/add.txt" "$STAGE/delete.txt" | wc -l)
    dist_same=0
    mkdir -p "$STAGE/dist"; tar -xzf "$STAGE/dist.tar.gz" -C "$STAGE/dist"
    if diff -rq "$STAGE/dist" "$DIR/dist" >/dev/null 2>&1; then dist_same=1; say "web app: identical to live"; else say "web app: changes"; fi
    if [ "$n" -eq 0 ] && [ $dist_same = 1 ] && [ "${FORCE:-0}" != 1 ]; then
        say "nothing to deploy"; [ "$CMD" = plan ] && exit 3
        # Keep the last real deploy's TS: it names the backup that --rollback needs.
        last_ts=$(cut -d' ' -f2 "$DIR/.deployed-revision" 2>/dev/null || true)
        echo "$REV ${last_ts:-$TS}" > "$DIR/.deployed-revision"; exit 3
    fi
    [ "$CMD" = plan ] && { say "plan only: nothing changed"; exit 0; }

    free_kb=$(df -Pk "$DIR" | awk 'NR==2{print $4}')
    [ "$free_kb" -gt 1048576 ] || die "less than 1 GB free next to $DIR; free space before deploying"
    BK=$BK_ROOT/$TS
    mkdir -p "$BK"; chmod 700 "$BK_ROOT" "$BK"
    say "== backups in $BK"
    docker exec $PG pg_dump -U openlevel -d openlevel -Fc > "$BK/db.dump"
    cat "$STAGE/change.txt" "$STAGE/delete.txt" > "$BK/replaced.txt"
    tar -cf "$BK/app-before.tar" -C "$APP" -T "$BK/replaced.txt"
    cp "$STAGE/add.txt" "$BK/added.txt"
    tar -czf "$BK/dist-before.tar.gz" -C "$DIR/dist" .
    cp "$DIR/.deployed-revision" "$BK/revision-before.txt"
    cp "$0" "$BK/remote.sh"
    echo "$PUBLIC_URL" > "$BK/public-url.txt"
    [ ! -f "$STAGE/rollback.sql" ] || cp "$STAGE/rollback.sql" "$BK/rollback.sql"
    echo "$REV" > "$BK/rev.txt"
    say "database dump $(stat -c %s "$BK/db.dump") bytes, $(wc -l < "$BK/replaced.txt") app files, dist, revision"

    on_fail() {
        trap - ERR INT TERM
        echo "== failed; rolling back deploy $TS" >&2
        if bash "$BK/remote.sh" rollback-unrecorded "$DIR" "$TS"; then echo "ROLLED BACK: the site is on the previous revision" >&2
        else echo "ROLLBACK FAILED: check the site now; backups are in $BK" >&2; fi
        exit 1
    }
    trap on_fail ERR INT TERM

    if [ -n "${MIGRATE:-}" ] && [ "$MIGRATE" != none ]; then
        say "== migration (one transaction)"
        docker exec -i $PG psql -U openlevel -d openlevel -1 -v ON_ERROR_STOP=1 -q < "$STAGE/migrate.sql"
        touch "$BK/migrated"   # only once it committed; -1 makes it all or nothing
    fi
    say "== app files"
    (cd "$STAGE/rev" && cat "$STAGE/change.txt" "$STAGE/add.txt" | tar -cf - -T -) | tar -xf - -C "$APP" --no-same-owner
    while IFS= read -r p; do [ -z "$p" ] || rm -f "$APP/$p"; done < "$STAGE/delete.txt"
    say "== explicit restart"
    restart_api
    say "== web app"
    replace_dist "$STAGE/dist.tar.gz"
    say "== live probes"
    probe "$PUBLIC_URL"
    echo "$REV $TS" > "$DIR/.deployed-revision"
    trap - ERR INT TERM
    ls -1dt "$BK_ROOT"/*/ 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -rf || true
    say "DEPLOYED $REV ($TS)"
    ;;
*)
    die "unknown command $CMD"
    ;;
esac
