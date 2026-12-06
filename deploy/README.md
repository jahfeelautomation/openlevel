# Deploying OpenLevel

`deploy/deploy.sh` is the one way OpenLevel reaches the server.
It does the same steps every time, and it rolls itself back if any step after the backups fails.

## Setup, once per machine

Server details never go in this repo.
Put them in `~/.config/openlevel/deploy.env` (or point `OPENLEVEL_DEPLOY_CONFIG` at another file), or export them:

```sh
OPENLEVEL_DEPLOY_HOST=<ssh destination, ideally an alias from ~/.ssh/config>
OPENLEVEL_DEPLOY_DIR=<the compose folder on the server: app/, dist/, docker-compose.yml>
OPENLEVEL_PUBLIC_URL=<https://the live site>
```

You need `ssh` as root to the host, Node and npm, and Git Bash on Windows.
The server needs bash, docker compose, curl, python3, flock and GNU coreutils (`date -d`, `tail --pid`).

## Use

```sh
deploy/deploy.sh <rev> --dry-run      # build, test, and show what would change on the server; changes nothing
deploy/deploy.sh <rev>                # deploy
deploy/deploy.sh --rollback <TS>      # undo the live deploy, using the TS it printed
```

A rollback only undoes the deploy that is live now. To go back further, roll back the newer deploys first, one at a time.

Options:

- `--migrate <file.sql>` runs a migration in one transaction, after the backups and before the new code starts. Use `--migrate none` when `db/` changed but nothing needs running. A change under `db/` stops the deploy until one of the two is given.
- `--rollback-sql <file.sql>` is saved with the deploy and runs first on a rollback, but only if the migration ran. Use it when the old code would misread rows the new code wrote. For example, hold list campaigns so the old code cannot send them to everyone.
- `--accept-drift` goes ahead even though live files differ from git (see below). The backup keeps the live copies.
- `--force` deploys, restarts, and probes even when nothing differs, or when `<rev>` is older than live.
- `--skip-tests` skips the full test suite. The suite already ran on the pull request, but run it unless there is a reason not to.

## What it does

1. **Revision.** `<rev>` must be on `origin/master`, because only merged work ships. The live revision comes from the server's `.deployed-revision`.
2. **Checks.** It builds a fresh detached worktree of `<rev>`, runs `npm ci`, typecheck, the web build and the full test suite. Any failure stops the deploy with nothing touched.
3. **Plan, on the server.** It compares every file the API runs from (`server/`, `db/`, `package.json`, `package-lock.json`, `tsconfig.json`) between the new revision, the live revision and the live disk, ignoring CRLF. The web app ships as the built `dist/`, so `src/` is never copied.
   - It lists the files that change, are added or are deleted. Anything else in the app folder (`.env`, `node_modules`, docs, mobile, files that exist only on the server) is never touched.
   - It stops on **drift** (a live file that matches neither revision, meaning someone edited the server), on a `db/` change without `--migrate`, and on a dependency change. A dependency change needs `npm ci` inside the api container, which this script does not do.
4. **Backups.** It takes a lock so two deploys cannot overlap, and needs 1 GB free. The backups go in `backups/deploys/<TS>/`: a database dump, the files about to be replaced or deleted, the list of added files, the web app, the old revision, and this script itself. The newest 10 deploys are kept.
5. **Apply.** It runs the migration, if any, then writes the files and deletes the removed ones.
6. **Explicit restart.** It runs `docker compose restart api`, then waits until the container reports healthy **and** its start time is after the restart. `up -d` alone does not restart the API when the env file is unchanged, and tsx does not reload files.
7. **Web app.** It replaces the contents of `dist/` in place, because nginx bind-mounts the folder.
8. **Live probes.** `<url>/health` must be OpenLevel's answer, and `<url>/` must be byte-identical to the `dist/index.html` just written. That proves the proxy is serving this build.
9. **Record.** It writes `<rev> <TS>` to `.deployed-revision`.

The apply (steps 4 to 9) runs detached on the server, and your terminal only follows its log, so a dropped connection cannot stop it halfway.
If step 5, 6, 7 or 8 fails, or the apply is interrupted, the rollback runs on its own. The rollback restores the files, removes the added ones, puts back the web app and the revision, restarts with the same check, and probes again. It exits non-zero unless the site answers.
A migration is not undone, so migrations must be additive. The database dump from before the migration stays in the backup folder.
