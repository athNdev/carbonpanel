# Public demo promotion and rollback

The public demo is its own host and its own release pointer. Nothing here
touches Stable, Nightly, Pages, the container registry, GitHub releases or
Jira; the demo lane reads an already-packaged artifact and swaps one symlink.

## Shape

```
/srv/public-demo/
  releases/<source_sha>/   immutable tree from "Public demo artifact"
  current -> releases/<source_sha>
```

`web/public-demo-promotion.yml` (`Public demo promotion`) is the only lane that
writes to that host. It is dispatch-only, and the write job sits behind the
`public-demo` environment, so a human approval is required even once the
automatic trigger is enabled. It fails closed when `DEMO_HOST` / `DEMO_SSH_KEY`
are absent, and it refuses to run unless the confirmation phrase
`promote-public-demo` is supplied.

A promotion is:
1. resolve the successful `Public demo artifact` run for the exact 40-hex
   commit (rollback resolves the previous commit),
2. re-verify the packaged bytes: `artifact.manifest-head` and
   `sourceCommit=` match the commit, `assetDigest` is 64-hex, the extracted
   `demo.json` names the same `sourceRevision`, and `artifact.demo-stamp` ends
   with the short sha,
3. rsync the tree to `releases/<sha>/`, swap `current` with
   `ln -sfn … current.new && mv -Tf current.new current`,
4. health-check `demo.json` and `/` over HTTPS.

If the health check fails after the swap, the `rollback` job points `current`
back at `previous_sha` and verifies the served stamp again.

## Rollback runbook

1. Dispatch **Public demo promotion** with `mode: rollback`, `previous_sha` set
   to the release to restore, `confirm: promote-public-demo`.
2. Watch the `verify` job: it re-verifies the previous artifact's manifest,
   digest and stamp before any swap.
3. Watch `deploy`: one symlink swap, then the same `demo.json` health check.
4. Confirm the served `version.json` and the in-page footer source stamp name
   the restored commit.

A rollback is the same atomic swap as a promotion, so it does not need a cache
purge, an edge rule change or DNS. Cut-over takes seconds; the only slow part
is the approval.

## Enabling automatic promotion (demo only)

Once the `public-demo` environment has a required reviewer, add to
`public-demo-promotion.yml`:

```yaml
on:
  workflow_run:
    workflows: ["Public demo artifact"]
    types: [completed]
    branches: [main]
```

and extend the `resolve` guard so a `workflow_run` event maps to the artifact
run that triggered it. Keep it demo-only: no workflow in this lane may publish
Nightly, Stable, docs or a registry entry, and the environment approval stays
on. Nightly continues to publish exactly as it does today.

## Rehearsal

`scripts/public-demo/rehearse-rollback.mjs` models the host: it serves a
release directory chosen through a `current` pointer file and walks
promote → rollback → forward, asserting `demo.json`, `version.json` and `/`
after every swap. It uses only `node:` builtins.

```sh
node scripts/public-demo/rehearse-rollback.mjs \
  --promote  <dir of the promoted build> \
  --rollback <dir of the previous build> \
  --expect-promote <40-hex promoted commit> \
  --expect-rollback <40-hex previous commit>
```

What a passing run proves: the swap mechanics serve the right bytes, the stamp
binding in `demo.json`/`version.json` is what the health check reads, and
rolling back and forward again is reversible. What it does not prove: the ssh
transport, `rsync --delete` behaviour and host filesystem permissions — those
need the scratch host, and the workflow is written to fail closed until they
are configured.

Rehearsal evidence from the parity pass is recorded in
`docs/operations/public-demo-promotion-rehearsal.md`.
