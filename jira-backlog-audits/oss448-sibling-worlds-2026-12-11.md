# OSS-448 slice 7 — sibling world discovery

- Date: 2026-12-11
- Worktree: `C:/carbonpanel-wt/oss448-worlds`
- Base: `7b6758b9edbdc6640b40b81ef5de510880bfa208`
- Implementation head: `aa07b438c11fd98de5d2491bffc4cce231357c08`
- Branch: `feat/oss448-sibling-worlds`

## Problem

World View resolved only `cfg.ActualLevelName()` (`internal/worldview/native_scope.go`). Bukkit-family
servers keep the Nether, End and custom dimensions as sibling save folders (`world_nether`,
`world_the_end`, or arbitrary folder names), each with its own `level.dat` and `region/`. Those folders
were never listed by `ListWorldViewTargets`, so a server with several saves exposed one map.

## Design

### Discovery

`NativeMap.siblingLevels` (`internal/worldview/native_map.go`) enumerates the immediate children of
the server root through the node-confined `nodestorage.Accessor` (`acc.ReadDir(".")`). A directory is
accepted only when it:

1. is a directory, not the configured primary level name;
2. passes the save-folder rule (`internal/db/server_level.go:PlainLevelName`) — one path component,
   no separators, no `.`/`..`, no leading `-`;
3. has a regular `level.dat` file; and
4. has a `region/` directory.

Results are sorted with `sort.Strings`, so repeated inventory calls have stable order. The primary
target remains first; siblings follow alphabetically. Discovery returns nothing when the node
accessor is unavailable, the server has no storage root, the world is mid-operation, or the native
work slots are busy.

### Listing seam

`Service.ListWorldViewTargets` (`internal/worldview/service.go`) appends one additive
`WorldViewTarget` per sibling, using the existing `targetFor` path with a
`WorldRef{kind: SERVER_LOCAL, serverId, levelName}`. No proto field was added, renamed or removed,
and the primary target is unchanged. Sibling names are `"<server> (<level>)"` so cards are
distinguishable; an empty server name falls back to the level name. Because the existing UI renders a
flat target list keyed by target href, fleet inventory displays the siblings without frontend edits.

### Opening a sibling

`NativeMap.inspect` first tries the primary-only resolver. On `errNativeWorldMismatch` it accepts a
server-local ref's `LevelName` through `resolveNativeScopeAtLevel`, but only after the plain-name
check. For a sibling it re-stats `region/` through the confined accessor before reading `level.dat`.
`resolveNativeScopeAtLevel` clears binding identity for siblings, so a World Library binding cannot
silently retarget a sibling map.

`serveAsset` and `currentNativeServer` revalidate at the issued level instead of assuming the active
primary level. `nativeScope` now carries `sibling bool`; a primary-issued scope (`sibling=false`) does
not compare equal to the same folder re-resolved as a sibling after the operator changes the
configured level, so the existing "world changed; reopen the map" 409 behaviour is preserved. A
sibling scope also does not become valid if that folder is later promoted to primary.

## Confinement argument

- Every path is resolved by `m.storage.ForNode(ctx, scope.node, scope.dataRoot)`. The controller never
  joins a host path from the request and never calls `filepath.Join` on an untrusted name.
- Directory names come from the accessor's own `ReadDir`; accepted names additionally pass
  `PlainLevelName`, which rejects `/`, `\`, `:`, NUL, CR/LF, `.` and `..`.
- Only immediate children are considered (`level.dat` and `region/` are appended to a validated single
  component), so neither `../` nor an absolute path can become a level.
- `level.dat` and `region/` are verified with `acc.Stat`; a sibling must still validate through
  `readNativeLevel` for status and through the issued-scope equality check for assets.
- Bindings are never loaded for siblings. A sibling target ref carries a level name only, and binding
  and snapshot worlds remain on the original primary path.

## Tests

Added `internal/worldview/native_siblings_test.go` with a temporary fixture tree:

- `TestNativeInventoryDiscoversSiblingWorlds`: primary + `world_nether` + `world_the_end`,
  `world_backup` with `level.dat` but no `region/`, and `plugins` without `level.dat`. Asserts the
  primary and exactly the two complete siblings are listed in deterministic order with
  `SERVER_LOCAL` refs and `NATIVE_AVAILABLE` state.
- `TestNativeSiblingRefsResolveAndRefuseUnsafeNames`: sibling status and native session succeed; the
  sibling manifest is served through `serveAsset`'s scope recheck; `../../outside` and `/etc` return
  `errNativeWorldMismatch`; `world_backup` returns `errNativeSourceAbsent`.
- `TestNativeInventoryKeepsSiblingsWhenPrimaryIsMissing`: configured primary `world` absent, both
  siblings still listed and openable; the missing primary is not advertised as readable.
- `TestNativeSiblingSessionRejectsPrimaryLevelChange`: a sibling scope is marked `sibling`, and
  promoting that folder to the configured level changes the resolved scope, forcing a re-open.

Commands and results:

```text
go build ./...                                                   exit 0
go vet ./internal/worldview/...                                  exit 0
go test -count=1 ./internal/worldview/...                        ok github.com/athNdev/carbon-panel/internal/worldview
go test -count=1 ./internal/rpc/ -run TestNativeWorldViewSessionReadsTerrainThroughScopedProxy
                                                                 ok github.com/athNdev/carbon-panel/internal/rpc
```

The existing `internal/rpc` test covers `ListWorldViewTargets` and the native proxy through the real
Connect service; its fixture has only the primary save, so the assertion of one primary target is
unchanged.

## Residual

- No RPC/proto or frontend changes. The `?server=` scoped route still calls `GetWorldViewStatus`
  without a world ref and therefore shows only the configured primary; the fleet list shows the
  additive sibling entries. A per-world picker in scoped mode is follow-up UI work.
- Discovery runs for every listed server with a native map, not only servers without an explicit
  renderer. That is deliberate so a mixed fleet still exposes local saves, but it costs one confined
  root read per server per inventory call; each sibling target then spends one entry from the existing
  native inventory probe budget. Servers with many saves can therefore show later siblings as
  deferred until the map is opened.
- Symlink handling is whatever the node accessor already enforces for `Stat`/`ReadDir`; this slice adds
  no controller-side path handling.
- No live Bukkit/Paper server was started; coverage is filesystem fixtures plus the existing RPC
  integration fixture.

## Verdict

Verdict: pass — backend discovery, additive listing, confined sibling selection and tests are in place.
Verdict reasons: `internal/worldview/native_map.go` adds `siblingLevels` over `acc.ReadDir` and stats `level.dat`/`region/`; `internal/worldview/native_scope.go` adds `resolveNativeStorage`, `resolveNativeScopeAtLevel`, `sibling` scope marker and `PlainLevelName`-backed validation; `internal/worldview/service.go:93-113` appends sibling targets; `internal/worldview/native_siblings_test.go` covers primary+nether+end, missing `level.dat`, no `region/`, traversal/absolute names and missing primary; `go build ./...`, `go vet ./internal/worldview/...`, `go test -count=1 ./internal/worldview/...` and the RPC native integration test all exit 0.
