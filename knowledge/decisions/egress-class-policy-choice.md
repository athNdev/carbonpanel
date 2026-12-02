---
type: Decision
title: "Named egress classes — Choice + Alternatives"
description: "pkg/utils exposes three immutable EgressPolicy values, one per outbound"
status: stable
owners: [oss-runtime]
sources:
  - title: Parent concept
    resource: egress-class-policy.md
---
# Choice

`pkg/utils` exposes three immutable `EgressPolicy` values, one per outbound
family. Provider egress carries a fixed host allowlist (known provider hosts
plus the trusted indexer origin) and a private-target decision derived from the
indexer's own policy; a public indexer still forces public-only and a private
host outside the allowlist is refused. Webhook egress carries the exact origin
of the operator-configured receiver, so a redirect to any other origin is
refused. Archive egress carries both `security.allow_private_archive_egress`
and the destination server's named node: an empty node id denies RFC1918
targets even when the flag is set. Loopback and link-local stay blocked for
every class.

`ValidateURLForEgress` and `NewSafeHTTPClientForEgress` apply the same policy
to the initial request (via a policy `RoundTripper`), dial time and every
redirect. Provider and webhook callers also validate before building a request.
`RedactURL` strips credentials and sensitive query values before any log line or
client-facing error; parsing and `url.Error` details never reflect a raw URL.

Proxy-only deployments opt in with `NewSafeHTTPClientForEgressViaProxy`. Only
the endpoint's construction-time addresses on its port are exempt from the dial
guard. An unresolvable endpoint fails closed without echoing the URL, and a
later-resolved address is not exempt. The full `EgressPolicy` still runs before
the proxy URL is returned; ADR 0043 documents the remaining DNS-rebinding
(TOCTOU) window, and existing constructors keep `Proxy=nil`.

The single opt-in is `provider_egress_proxy_url`
(`CARBONPANEL_PROVIDER_EGRESS_PROXY_URL`); empty keeps direct provider clients.
When set, `mod_search.go` builds Modrinth, Hangar and CurseForge browse and
plugin install clients with the proxy constructor, reusing the provider
allowlist, timeout and User-Agent policy. A malformed URL fails configuration
validation; an unresolvable endpoint fails provider requests closed. The value
may carry credentials and is never logged, and `HTTP_PROXY`/`HTTPS_PROXY` are
never honored for provider traffic.

The `DISCO_ALLOW_LOOPBACK_TEST` escape hatch is honoured only inside a Go test
binary (`testing.Testing()`) with the variable explicitly set to `1`; production
builds cannot enable loopback through the environment. Controller-local
remote-archive saves use `pkg/files.AtomicWriter`: the staged file stays `0600`
inside a private `0700` same-filesystem directory until the final rename; a new
destination takes the umask-masked mode and an existing one keeps its mode and
owner, so no restrictive file is broadened and a failed copy aborts staging.

# Alternatives

One shared `allowPrivate` boolean let a user-supplied archive URL inherit a
homelab webhook's latitude; raw URLs could leak credentials. A build-tag test
bypass could be omitted from a release, and in-place writes exposed a truncated
target. The policy object keeps each grant distinct; staged publish keeps the
previous file intact until the whole copy succeeds.
