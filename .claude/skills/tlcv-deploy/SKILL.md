---
name: tlcv-deploy
description: Check, hold, force or roll back a production deploy of node-tlcv (https://ccrl.live/, host outpost). A merge to main deploys by itself through autodeploy on coder, so "deploy" mostly means verifying that it happened. It also covers running node-tlcv locally against a live broadcast port, and testing a dependabot PR (`npm test` is a no-op). Use it for "Squash merged. Sync local and cleanup. Then deploy." (node-tlcv), "deploy node-tlcv", "push it live", "is ccrl.live running the commit I merged?", "is ccrl.live up after the deploy", "why is my merge not live", "roll back ccrl.live", "launch the server against a few graham ports", "is this dependabot PR safe to merge". The merge, sync and branch cleanup belong to github-pr. It is not for homelab services or changes to the unit, Caddy or autodeploy itself (use homelab's service-deploy), and not for uci-to-tlcs.
---

# tlcv-deploy: node-tlcv in production

`docs/deploy.md` describes production; read it first. The homelab runbook
`~/projects/homelab/resources/config/node-tlcv/AGENTS.md` wins on facts about the host.

| Production | |
|---|---|
| Host, checkout, unit | `outpost`, `/opt/node-tlcv`, `node-tlcv` |
| Live config | `/var/lib/node-tlcv/config/config.json`; the service owns it, never overwrite it |
| Normal deploy | autodeploy on coder: the head of `main`, after 5 quiet minutes and green CI |
| Manual deploy | `~/projects/homelab/resources/config/node-tlcv/deploy.sh` (dry run), then `--apply` |

## "Squash merged … then deploy"

The merge was the deploy. Do the cleanup with **github-pr**, then check:

```sh
git fetch -q origin && git rev-parse origin/main
autodeploy status | sed -n '/^== node-tlcv/,/^}/p'      # on coder
curl -s -o /dev/null -w '%{http_code}\n' https://ccrl.live/
```

- `deployed` equals `origin/main` and the page answers 200: done. Report the commit.
- Otherwise it is usually still waiting: `main` must be quiet for 5 minutes, then the build runs. Say so, and check again after that time. Don't deploy by hand to save minutes.
- Optional: the live bundle is `curl -s https://ccrl.live/ | grep -o 'index-[A-Za-z0-9_-]*\.js'`, and it changes only when the frontend changed. Compare it with the files that the host built: `ls /opt/node-tlcv/build/public/assets` on outpost (its ssh address is in the homelab runbook).

## Why is it not live?

`autodeploy status` and `journalctl --user -u autodeploy.service --since '-1 h' --no-pager | grep node-tlcv` give the reason:

| Seen | Meaning | Way out |
|---|---|---|
| `first_seen` is less than 5 minutes old | waiting for a quiet `main` | wait |
| `ci_failed` | the GitHub checks of the head failed | fix `main` |
| `held` | the merge changed `.env.example`, `.node-version` or `.nvmrc` | mirror it in homelab `resources/config/node-tlcv/`, or `autodeploy ack node-tlcv` |
| `hl_wait` | homelab's `main` is not green, which holds every app | fix homelab's CI |
| `failed` | the deploy itself failed | read the journal, fix it, then `autodeploy retry node-tlcv` |
| `drift` | the host runs another commit than the recorded one | `autodeploy seed node-tlcv <full sha>` if the host is right |
| `(paused)` | someone paused it | ask before `autodeploy resume node-tlcv` |

`ack`, `retry`, `seed` and `resume` can start a deploy, so they need the user's go-ahead.

## By hand, or a rollback

Only on an explicit ask. The commands are in `docs/deploy.md` under "By hand": pause, dry run, `--apply` with the full sha, seed, resume. Three things go wrong there:

- **Without `seed`,** autodeploy still has the old commit on record. On 2026-12-23 it rolled the run app back that way.
- **`resume` installs the head of `main`.** For a rollback, stay paused until `main` has the revert.
- **`deploy.sh` refuses** a homelab checkout that is not clean and merged. Fix the checkout; don't work around it.

## Before a merge

**Every merge to `main` restarts the app and drops the viewers' sockets, docs-only merges too**, because autodeploy has no path filter. Tell the user when they are about to merge during a broadcast, and batch small PRs.

## Run it locally against a live broadcast

Use this for "launch the server on your machine against a few graham ports; I'll connect and verify by hand".

```sh
npm run build
S=<scratchpad>; mkdir -p $S/cfg $S/pgns
echo '{"connections":["GrahamCCRL.dyndns.org:16073"]}' > $S/cfg/config.json
run-logged tlcv-debug-16073 --log $S/server.log -- env PORT=8099 CONFIG_DIR=$S/cfg PGNS_DIR=$S/pgns LOG_LEVEL=debug node build/src/main.js
systemctl --user list-units 'run-tlcv-debug*' --no-legend      # find the unit name
systemctl --user stop run-tlcv-debug-16073-<ts>                 # stop it this way, never pkill
```

- `CONFIG_DIR` and `PGNS_DIR` (`src/config/env.ts`) keep the repo's `config/config.json` and `pgns/` untouched.
- Each broadcast port can be watched by only one local instance, because the UDP bind is the broadcast port (`docs/gotchas.md`). Use one port per instance.
- Give the user the port (8099 here) and the stop command.

**Screenshots.** Playwright is not a dependency here and is not installed globally: `require('playwright')` fails. Load it from a project that has it, for example `require('/home/jhonnold/projects/run/node_modules/playwright')`, and take 1440, 834 and 390 px wide shots.

## Dependabot PR check

`npm test` is `echo OK`. There are no tests. For each PR:

1. Check it out in a worktree.
2. Run `npm ci && npm run build && npm run check && npm run lint`.
3. Start it as in the local run above, and confirm the server starts, connects to a broadcast and receives updates.

The user's correction: "make sure, along with what you already said, `npm run build && npm run start` work (i.e. the server starts connects and receives notifications)".

Then merge the safe ones with **github-pr**, close together: `main` must be quiet for 5 minutes before a deploy, so the batch goes out as one restart. A dependency that needs a newer Node than production's Debian Node 20 fails the build on the host, even when it passes here.

## Gotchas

- **Never write to the live `config.json`** (`/var/lib/node-tlcv/config/`). The running service owns it, and clobbering it can drop live broadcasts.
- **`/var/www/node-tlcv`, the unit `tlcv` and `ssh ccrl` belong to the old box**, which was terminated on 2026-12-14. Old plans in `docs/plans/` still name them.
- **Never print the unit's environment or `/opt/node-tlcv/.env`** (no `systemctl cat` or `show` into the transcript). They hold the admin password and the Lichess token.
- **Some log noise after a restart is normal.** "Received an odd ordering of messages!" and "Failed to parse … Loading from FEN" are the service catching up.
- **Never commit `config/config.json` from the main checkout.** It is dirty on purpose; work in a worktree.
