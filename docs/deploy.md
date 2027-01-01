# Deploying to Production

Production is https://ccrl.live/. **A merge to `main` deploys it.** There is no manual step.

The homelab repo runs the app and owns the details: `resources/config/node-tlcv/AGENTS.md`
(on coder: `~/projects/homelab/resources/config/node-tlcv/AGENTS.md`). This page holds what
you need when you work in this repo.

## Production environment

- **Host**: `outpost` (AWS EC2, Debian 13 arm64). Its ssh address is in the homelab
  runbook. The old `ccrl` box (`/var/www/node-tlcv`, unit `tlcv`) was terminated on 2026-12-14.
- **Checkout**: `/opt/node-tlcv`, owned by `jhonnold`. The app runs as the system user `tlcv`,
  which only reads it.
- **Process**: systemd unit `node-tlcv` (`node build/src/main.js`, port 8080), on the Node version in
  `.node-version`. Caddy is in front.
- **State**: `/var/lib/node-tlcv/config/config.json` and `/var/lib/node-tlcv/pgns/`, set with
  `CONFIG_DIR` and `PGNS_DIR`. They are outside the checkout, so a deploy cannot overwrite them.
- **Settings**: the non-secret ones are in the homelab repo. The secrets are in
  `/opt/node-tlcv/.env`, which the deploy writes from Vaultwarden.

> **CRITICAL**: never overwrite the live `config.json`. The running service writes it
> (`src/config/config-store.ts`: broadcast connections, kibitzer ids, connection history), and
> clobbering it can close or lose live broadcasts. The repo's `config/config.json` is only for
> local runs.

## What happens after a merge

`autodeploy` runs on coder every minute. It deploys the head of `main` when all of these hold:

1. `main` has not moved for 5 minutes, so a merged stack deploys once.
2. The GitHub checks on that commit are green.
3. The homelab repo's own `main` is green.

It checks out the commit, copies `config.json` to `config.json.pre-<sha>` (the newest 5 stay),
runs `npm ci` and `npm run build` while the old version keeps running, and then **restarts the
app**.

> **Every merge restarts the app, a docs-only merge too.** There is no path filter. The restart
> drops every viewer's socket for a moment and logs on to the broadcasts again, so merge at a
> quiet time.

A change to `.env.example`, `.node-version` or `.nvmrc` **holds** the deploy, because the homelab
repo must mirror it: land that change there, or run `autodeploy ack node-tlcv`.

## Verification

```bash
autodeploy status                     # on coder: "deployed" is the commit; also held, failed, ci_failed
git rev-parse origin/main             # the same commit when the deploy is done
curl -s -o /dev/null -w '%{http_code}\n' https://ccrl.live/
```

Logs are in the journal and in Loki: `{host="outpost", service="node-tlcv"}`.

Warnings like `Received an odd ordering of messages!` and `Failed to parse ... Loading from FEN`
just after a restart are normal. The service reconnects in the middle of a broadcast and skips old
messages until it catches up.

## By hand

Only when autodeploy cannot do it, or to go back to an older commit. Run it on coder, from a clean
homelab checkout at its merged `main`:

```bash
cd ~/projects/homelab/resources/config/node-tlcv
autodeploy pause node-tlcv
./deploy.sh -e tlcv_rev=<full sha>            # dry run
./deploy.sh --apply -e tlcv_rev=<full sha>
autodeploy seed node-tlcv <full sha>          # record what is live
autodeploy resume node-tlcv                   # deploys main's head if that is another commit
```

For a rollback, keep autodeploy paused until `main` has the revert or the fix. Without the pause,
or after `resume`, it installs the head of `main` again.
