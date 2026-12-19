# Plan: fix-vitest-tmp-dir — unit tests fail in fresh checkouts/worktrees

Branch: `fix-vitest-tmp-dir` (rename to `<TICKET>-fix-vitest-tmp-dir` after ticket creation, per `hack/branch.sh` convention)
Epic: [SRVOCF-1166](https://redhat.atlassian.net/browse/SRVOCF-1166)

## Context

`vitest.config.mts:10` passes `--localstorage-file=.tmp/vitest-localstorage` to node. The `.tmp/` directory is gitignored (`.gitignore:28`) and nothing in the setup flow creates it. Node's localStorage (SQLite) does not create parent directories. In any fresh clone or worktree, `yarn install && yarn test` therefore fails **all** suites with:

```
Error: unable to open database file
 ❯ CookieStore.getCookieStoreIndex node_modules/msw/src/core/utils/cookieStore.ts:47:39
```

The main checkout only works because a `.tmp/` dir was created there historically. The Konflux container build is unaffected (it runs `yarn build`, not tests).

**Verified constraint:** Yarn 4 does NOT run the `prepare` script on `yarn install` (neither with cached nor fresh installs, even with `enableScripts: true`). So `yarn install` alone can never fix this; an explicit `make prepare` (documented in the README) is the fix path.

## Step 1 — Create the bug ticket

**Show this content to the user for review before creating. Never push to Jira without approval.** (Project rules, AGENTS.md.)

Create under epic SRVOCF-1166 with: **Assignee:** Stanislav Jakuschevskij, **Status:** In Progress, **Priority:** Major, **Story points:** 1, **Labels:** tooling, tier-na.

Ticket content (follows `docs/templates/jira-bug-template.md`):

````markdown
### Summary

Unit tests fail in fresh checkouts and worktrees because the `.tmp` directory required by vitest's localStorage database is never created.

Every bug fix requires a regression test (see [TESTING.md](https://github.com/openshift/faas-console-plugin/blob/master/docs/TESTING.md#L16)). See *Fix* below for the verification strategy for this tooling bug.

### Steps to Reproduce

1. `git worktree add ../fresh-wt -b fresh master` (or a fresh clone)
2. `cd ../fresh-wt && yarn install --immutable`
3. `yarn test`

### Expected Behavior

All test suites pass.

### Actual Behavior

All suites fail to load with:
`Error: unable to open database file` from `msw/src/core/utils/cookieStore.ts` (CookieStore.getCookieStoreIndex).

### Environment

Any fresh clone or worktree. Existing checkouts with a leftover `.tmp/` are unaffected. Yarn 4.19 (pinned via `yarnPath`).

### Root Cause

`vitest.config.mts` passes `--localstorage-file=.tmp/vitest-localstorage`. `.tmp` is gitignored and nothing creates it; node's localStorage does not create parent directories. Yarn 4 never runs the `prepare` script on install, so setup cannot happen implicitly.

### Fix

- `package.json` `prepare` script: `husky && mkdir -p .tmp`
- `Makefile`: new `prepare` target calling `yarn prepare`
- `README.md`: prep section before *Cluster setup* telling users to run `make prepare`

Regression coverage: this is build tooling, not product code; a unit test asserting a directory exists adds no value. Regression is covered by the fresh-worktree verification below and by the README documenting `make prepare` for every new checkout.

### References

- `vitest.config.mts:10`, `.gitignore:28`, `package.json` (`scripts.prepare`), `Makefile`
````

Creation sketch (adjust to actual field names, use `--raw`/`issue view` on an existing ticket to find the story-points custom field name):

```sh
jira issue create -tBug -P SRVOCF-1166 -s"<Summary one-liner>" -yMajor \
  -a"Stanislav Jakuschevskij" -l tooling -l tier-na \
  -T /tmp/ticket-body.md --no-input
jira issue move <KEY> "In Progress"
jira issue edit <KEY> --custom="<StoryPointsField>=1"   # find the field name first
```

After creation: rename the branch to match the convention:

```sh
git branch -m fix-vitest-tmp-dir <KEY>-fix-vitest-tmp-dir
```

Rename plan to match convention: `<date>-<ticket-id>-<name>.md`, e.g. 2026-07-15-SRVOCF-982-workflow-guide.md.

## Step 2 — Changes

1. **package.json** — extend the `prepare` script (creation of `.tmp` after husky):

   ```json
   "prepare": "husky && mkdir -p .tmp"
   ```

2. **Makefile** — add a `prepare` target under *Development* (calls `yarn prepare`, which installs husky hooks and creates `.tmp`):

   ```make
   prepare: ## Prepare workspace (husky hooks + .tmp dir for vitest localStorage)
   	yarn prepare
   ```

   Also add `prepare` to the `.PHONY` line.

3. **README.md** — insert a small prep section directly **before** the `### Cluster setup` heading (after the prerequisites list), around line 112:

   ````markdown
   ### Prepare

   Run once after cloning or creating a worktree:

   ```shell
   make prepare # install git hooks and create the .tmp dir required by unit tests
   ```
   ````

## Step 3 — Verification

1. Reproduce the bug first (optional, on the un-fixed code): fresh worktree, `yarn install --immutable`, `yarn test` → all suites fail with `unable to open database file`.
2. Apply the changes, then in the SAME fresh worktree: `make prepare` → confirm `.tmp/` exists.
3. `yarn test` → all suites pass (15 files, 246 tests on current master).
4. `make prepare` is idempotent (re-run → no errors).
5. `make lint` / commit lint pass; commit per `docs/references/commit-message-guide.md` (conventional commits: `fix: ...`).

## Step 4 — Wrap up

Move this plan to `docs/plans/completed/`, follow `.claude/create-pr.md`, push branch, open PR per the Pull Requests convention.
