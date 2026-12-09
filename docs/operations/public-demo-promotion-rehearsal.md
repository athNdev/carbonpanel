# Public demo promotion rehearsal — 2026-12-09

Scratch rehearsal of the promote → rollback → forward pointer swap described in
`docs/operations/public-demo-promotion.md`. No real host, no traffic, no
credentials were involved.

## Artifacts used

| Role | Commit | Build | `demo.json` version |
| --- | --- | --- | --- |
| promoted | `5e87eff4d97715876e1b673f2102d4e9c8998361` | `CARBONPANEL_BUILD_PROFILE=demo bash scripts/web-demo-build.sh`, `assetDigest e537446bb21f2b3a37ab915f69b914513abaeef1a105732751f0a9133b7e00f3` | `carbonpanel-v2.2.1-239-g5e87eff4d` |
| rollback target | `d7e5d60d59e008533652c692a6bb488807ec8163` | same script, `assetDigest be115bb593926dcac9ac89eb8c4b599983a53af43b2f4d4aa8ce8820beb93157` | `carbonpanel-v2.2.1-235-gd7e5d60d5` |

Both trees were produced by the public-demo packaging lane's own build script,
so the rehearsal exercises real artifacts rather than fixtures.

## Swap rehearsal

```
node scripts/public-demo/rehearse-rollback.mjs \
  --promote  release-5e87eff4 --rollback release-d7e5d60d \
  --expect-promote 5e87eff4d97715876e1b673f2102d4e9c8998361 \
  --expect-rollback d7e5d60d59e008533652c692a6bb488807ec8163
```

Result: 5/5 steps passed.

- promoted release serves its own stamp — `carbonpanel-v2.2.1-239-g5e87eff4d @ 5e87eff4d977`
- rollback swaps the pointer to the previous release — `carbonpanel-v2.2.1-235-gd7e5d60d5 @ d7e5d60d59e0`
- rolled-back release is internally consistent — `demo.json` and `version.json` agree
- forward to the promoted release restores it — `carbonpanel-v2.2.1-239-g5e87eff4d @ 5e87eff4d977`
- health check the workflow runs after a swap — `demo.json` and `/` answer

The pre-fence refusal copy is the only string that differs between the two
trees ("world binding publishes immediately" appears once in the promoted
build generation and not in the rollback tree at all), so the stamps are what
distinguish a swapped pointer, which is exactly what the workflow health-check
reads.

## Behavioural difference across the swap

Running the same browser flow (Browse Datapacks → search → Stage → restart) on
each tree:

- **Promoted tree (`5e87eff4d`)**: the scheduled-update card reports
  "1 change waiting. The live server is unchanged." with the next-restart
  window; the live datapack list is untouched; restarting the server installs
  `villager-tweaks.zip` exactly once and keeps the pre-existing
  `terra-sample.zip`; no console errors.
- **Rollback target (`d7e5d60d5`)**: the staged install shows the toast
  "Staged datapack Villager Tweaks. Find it in the Scheduled update card above
  the tabs." but no card is created, nothing is recorded, and nothing is
  installed after a restart — the change is silently lost.

That is the defect the promotions would carry and the rollback would
reintroduce, and it is the reason the rolled-back tree also fails the stage
assertions in the parity evidence.

## Not rehearsed

- ssh transport, `rsync --delete` semantics and host filesystem permissions —
  these need the scratch host. The promotion workflow fails closed until
  `DEMO_HOST` / `DEMO_SSH_KEY` exist in the `public-demo` environment.
- Automatic promotion on artifact success — deliberately left switched off
  until the `public-demo` environment has a required reviewer.
