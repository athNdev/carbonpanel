# ADR 0009: Shared design-system foundations

Status: Proposed

## Context

Carbon Panel's Svelte interface needs one maintained source for its color and
interaction foundations. The design-system guide, canonical tokens, component
source and standalone homepage serve different purposes and must not make the
application build depend on a separate checkout or service.

## Decision

The Panel repository owns the design-system guide and canonical CSS tokens in
its frontend source. The design-system homepage is a standalone repository
asset, separate from the application and its authentication or runtime builds.
Components remain product-owned Svelte implementations until a separately
reviewed shared-component distribution is justified. The guide documents their
contracts and adoption gaps; a changed token affects only consumers that use it.
Existing direct color literals are migration debt, not evidence of propagation.

## Consequences

- A reviewed token change must be verified in the affected application surfaces
  and standalone homepage examples.
- No package registry, sibling checkout, network access, or moving branch is a
  dependency of a production build.
- Token and guide updates do not by themselves prove accessibility, visual or
  behavioral parity. Review actual affected screens and states.
