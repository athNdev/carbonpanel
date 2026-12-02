package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func writeFile(t *testing.T, root, rel, content string) {
	t.Helper()
	p := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", p, err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", p, err)
	}
}

func baseBundle(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	writeFile(t, root, "src/main.go", "package main\n")
	writeFile(t, root, "docs/adr/0001-example.md", "# ADR 0001\n")
	writeFile(t, root, "knowledge/sections.yaml", "architecture: System structure and seams.\n")
	writeFile(t, root, "knowledge/overview.md", `---
type: Overview
title: Overview
description: Entry point for the knowledge base.
status: stable
owners: [oss-runtime]
---
See [runtime](architecture/runtime.md).
`)
	writeFile(t, root, "knowledge/architecture/runtime.md", `---
type: Architecture
title: Runtime model
description: How the daemon starts and which components it owns.
status: stable
owners: [oss-runtime]
code_refs:
  - src/main.go
---
The runtime starts here.
`)
	return root
}

func hasSubstring(values []string, want string) bool {
	for _, value := range values {
		if strings.Contains(value, want) {
			return true
		}
	}
	return false
}

func TestCleanBundle(t *testing.T) {
	root := baseBundle(t)

	fixed := lint(root, true)
	if len(fixed.Errors) != 0 {
		t.Fatalf("fix reported errors: %v", fixed.Errors)
	}
	if fixed.IndexesWritten == 0 {
		t.Fatal("expected index files to be written")
	}

	clean := lint(root, false)
	if len(clean.Errors) != 0 {
		t.Fatalf("clean bundle reported errors: %v", clean.Errors)
	}
	if clean.Concepts != 2 {
		t.Fatalf("expected 2 concepts, got %d", clean.Concepts)
	}
}

// conceptWithBodyLines builds a valid Overview concept whose total line count
// is the 7-line frontmatter plus bodyLines body lines.
func conceptWithBodyLines(bodyLines int, title string) string {
	var b strings.Builder
	b.WriteString("---\ntype: Overview\ntitle: " + title + "\ndescription: Entry point.\nstatus: stable\nowners: [oss-runtime]\n---\n")
	for i := 0; i < bodyLines; i++ {
		b.WriteString("body line\n")
	}
	return b.String()
}

func TestConceptLineCap(t *testing.T) {
	root := baseBundle(t)
	// 7 frontmatter lines + 54 body lines = 61, one over the limit.
	writeFile(t, root, "knowledge/overview.md", conceptWithBodyLines(54, "Overview"))
	r := lint(root, true)
	if !hasSubstring(r.Errors, "exceeds the 60-line limit") {
		t.Fatalf("expected a concept line-cap error, got %v", r.Errors)
	}
}

func TestConceptLineCapBoundary(t *testing.T) {
	root := baseBundle(t)
	// Exactly 60 lines must be accepted: the cap is inclusive.
	writeFile(t, root, "knowledge/overview.md", conceptWithBodyLines(53, "Overview"))
	if r := lint(root, true); len(r.Errors) != 0 {
		t.Fatalf("a 60-line concept must pass, got %v", r.Errors)
	}
}

func TestCountLines(t *testing.T) {
	cases := map[string]int{
		"":             0,
		"one":          1,
		"one\n":        1,
		"one\ntwo":     2,
		"one\ntwo\n":   2,
		"one\ntwo\n\n": 3,
	}
	for in, want := range cases {
		if got := countLines(in); got != want {
			t.Fatalf("countLines(%q) = %d, want %d", in, got, want)
		}
	}
}

func TestIndexLineCap(t *testing.T) {
	root := baseBundle(t)
	// Enough concepts in one directory to push the generated index past 150
	// lines. Each concept contributes one index line plus section headers.
	for i := 0; i < 160; i++ {
		writeFile(t, root, fmt.Sprintf("knowledge/concepts/c%03d.md", i), conceptWithBodyLines(0, fmt.Sprintf("Concept %d", i)))
	}
	r := lint(root, true)
	if !hasSubstring(r.Errors, "exceeds the 150-line limit") {
		t.Fatalf("expected an index line-cap error, got %v", r.Errors)
	}
}

func TestMissingType(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/overview.md", `---
title: Overview
description: Entry point.
status: stable
owners: [oss-runtime]
---
No type here.
`)
	r := lint(root, true)
	if !hasSubstring(r.Errors, "type is required") {
		t.Fatalf("expected a type error, got %v", r.Errors)
	}
}

func TestInvariantRequiresHumanVerification(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/invariants/data-safety.md", `---
type: Invariant
title: Data safety
description: Worlds survive cleanup.
status: stable
owners: [oss-runtime]
code_refs: [src/main.go]
---
Worlds survive cleanup.
`)
	r := lint(root, true)
	if !hasSubstring(r.Errors, "verified is required") {
		t.Fatalf("expected a verification error, got %v", r.Errors)
	}
}

func TestInvariantAcceptsAgentVerification(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/invariants/data-safety.md", `---
type: Invariant
title: Data safety
description: Worlds survive cleanup.
status: stable
owners: [oss-runtime]
code_refs: [src/main.go]
verified: { by: agent:mimo, at: 2026-10-23 }
---
Worlds survive cleanup.
`)
	r := lint(root, true)
	if len(r.Errors) != 0 {
		t.Fatalf("expected agent verification to be accepted, got %v", r.Errors)
	}
	if r.TrustMachine != 1 || r.TrustHuman != 0 {
		t.Fatalf("expected 1 machine-confirmed, got machine=%d human=%d", r.TrustMachine, r.TrustHuman)
	}
}

func TestInvariantRejectsUnknownActor(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/invariants/data-safety.md", `---
type: Invariant
title: Data safety
description: Worlds survive cleanup.
status: stable
owners: [oss-runtime]
code_refs: [src/main.go]
verified: { by: athN, at: 2026-10-23 }
---
Worlds survive cleanup.
`)
	r := lint(root, true)
	if !hasSubstring(r.Errors, "verified.by must start with human:, agent: or process:") {
		t.Fatalf("expected a verification actor error, got %v", r.Errors)
	}
}

func TestDraftInvariantAllowed(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/invariants/data-safety.md", `---
type: Invariant
title: Data safety
description: Worlds survive cleanup.
status: draft
owners: [oss-runtime]
code_refs: [src/main.go]
---
Worlds survive cleanup.
`)
	r := lint(root, true)
	if len(r.Errors) != 0 {
		t.Fatalf("draft invariant reported errors: %v", r.Errors)
	}
	if !hasSubstring(r.Warnings, "draft Invariant has no verification") {
		t.Fatalf("expected a draft verification warning, got %v", r.Warnings)
	}
}

func TestMissingCodeRef(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/architecture/runtime.md", `---
type: Architecture
title: Runtime model
description: How the daemon starts.
status: stable
owners: [oss-runtime]
code_refs: [internal/does-not-exist]
---
Missing.
`)
	r := lint(root, true)
	if !hasSubstring(r.Errors, "code_refs \"internal/does-not-exist\"") {
		t.Fatalf("expected a code_refs error, got %v", r.Errors)
	}
}

func TestBrokenLink(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/overview.md", `---
type: Overview
title: Overview
description: Entry point.
status: stable
owners: [oss-runtime]
---
See [missing](architecture/missing.md).
`)
	r := lint(root, true)
	if !hasSubstring(r.Errors, "does not resolve") {
		t.Fatalf("expected a link error, got %v", r.Errors)
	}
}

func TestForbiddenContent(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/overview.md", `---
type: Overview
title: Overview
description: Entry point.
status: stable
owners: [oss-runtime]
---
Deployment lives at https://192.168.1.10/admin.
`)
	r := lint(root, true)
	if !hasSubstring(r.Errors, "forbidden content: private network URL") {
		t.Fatalf("expected a forbidden content error, got %v", r.Errors)
	}
}

func TestForbiddenContentWorkstationPatterns(t *testing.T) {
	cases := map[string]string{
		"absolute Windows path": `Copied from C:\example\workspace\repo on start.`,
		"mDNS hostname":         `Reachable at panel.local from the LAN.`,
	}
	for want, body := range cases {
		root := baseBundle(t)
		writeFile(t, root, "knowledge/overview.md", `---
type: Overview
title: Overview
description: Entry point.
status: stable
owners: [oss-runtime]
---
`+body+`
`)
		r := lint(root, true)
		if !hasSubstring(r.Errors, "forbidden content: "+want) {
			t.Fatalf("%s: expected a forbidden content error, got %v", want, r.Errors)
		}
	}
}

func TestIndexFix(t *testing.T) {
	root := baseBundle(t)

	before := lint(root, false)
	if !hasSubstring(before.Errors, "index.md is missing or out of date") {
		t.Fatalf("expected a stale index error, got %v", before.Errors)
	}

	if r := lint(root, true); len(r.Errors) != 0 {
		t.Fatalf("fix reported errors: %v", r.Errors)
	}
	if r := lint(root, false); len(r.Errors) != 0 {
		t.Fatalf("bundle still reports errors after fix: %v", r.Errors)
	}
}

func TestReviewAfterWarning(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/overview.md", `---
type: Overview
title: Overview
description: Entry point.
status: stable
owners: [oss-runtime]
review_after: 2020-01-01
---
See [runtime](architecture/runtime.md).
`)
	r := lint(root, true)
	if !hasSubstring(r.Warnings, "has passed") {
		t.Fatalf("expected a review warning, got %v", r.Warnings)
	}
}

func TestDuplicateTitleWarning(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/architecture/second.md", `---
type: Architecture
title: Runtime model
description: Another concept with the same title.
status: stable
owners: [oss-runtime]
code_refs: [src/main.go]
---
Duplicate title.
`)
	r := lint(root, true)
	if !hasSubstring(r.Warnings, "duplicate title") {
		t.Fatalf("expected a duplicate title warning, got %v", r.Warnings)
	}
}

func TestQueriesPass(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/queries.yaml", "- query: runtime model\n  expect: architecture/runtime\n")
	r := lint(root, true)
	if len(r.Errors) != 0 {
		t.Fatalf("expected a passing query, got %v", r.Errors)
	}
	if r.QueriesChecked != 1 || r.QueriesPassed != 1 {
		t.Fatalf("expected 1/1 queries, got %d/%d", r.QueriesPassed, r.QueriesChecked)
	}
}

func TestUnknownQueryExpect(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/queries.yaml", "- query: runtime\n  expect: does/not-exist\n")
	r := lint(root, true)
	if !hasSubstring(r.Errors, "does not exist") {
		t.Fatalf("expected an unknown concept error, got %v", r.Errors)
	}
}

func conceptsForTest(t *testing.T, root string) []*concept {
	t.Helper()
	absRoot, err := filepath.Abs(root)
	if err != nil {
		t.Fatal(err)
	}
	concepts, errs := loadConcepts(absRoot, filepath.Join(absRoot, knowledgeDir))
	if len(errs) != 0 {
		t.Fatalf("load concepts: %v", errs)
	}
	return concepts
}

func TestGovernanceDefaultsAndValidation(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/invariants/data-safety.md", `---
type: Invariant
title: Data safety
description: Worlds survive cleanup.
status: draft
owners: [oss-runtime]
code_refs: [src/main.go]
---
Worlds survive cleanup.
`)
	if r := lint(root, true); len(r.Errors) != 0 {
		t.Fatalf("expected default governance to pass, got %v", r.Errors)
	}
	writeFile(t, root, "knowledge/invariants/data-safety.md", `---
type: Invariant
title: Data safety
description: Worlds survive cleanup.
status: draft
governance: bogus
owners: [oss-runtime]
code_refs: [src/main.go]
---
Worlds survive cleanup.
`)
	r := lint(root, true)
	if !hasSubstring(r.Errors, "unknown governance") {
		t.Fatalf("expected a governance error, got %v", r.Errors)
	}
}

func TestForPath(t *testing.T) {
	root := baseBundle(t)
	writeFile(t, root, "knowledge/invariants/data-safety.md", `---
type: Invariant
title: Data safety
description: Worlds survive cleanup.
status: draft
owners: [oss-runtime]
code_refs: [src/main.go]
---
Worlds survive cleanup.
`)
	matches := conceptsForPath(conceptsForTest(t, root), "src/main.go")
	if len(matches) == 0 {
		t.Fatal("expected a governing concept")
	}
	if matches[0].governance != "constraint" {
		t.Fatalf("expected constraint ranked first, got %q", matches[0].governance)
	}
}

func TestVerificationStale(t *testing.T) {
	verified := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	changed := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	if !isVerificationStale(verified, changed) {
		t.Fatal("expected verification to be stale")
	}
	if isVerificationStale(changed, verified) {
		t.Fatal("expected verification to be fresh")
	}
}

// Relative source resources are resolved against the concept's own directory.
// A link that points outside the tracked tree must be reported, even though
// the link parser itself accepts any string.
func TestSourceResourceMustResolve(t *testing.T) {
	root := baseBundle(t)
	const header = `---
type: Overview
title: Overview
description: Entry point for the knowledge base.
status: stable
owners: [oss-runtime]
sources:
  - title: Broken
    resource: %s
---
See [runtime](architecture/runtime.md).
`
	writeFile(t, root, "knowledge/overview.md", fmt.Sprintf(header, "../../missing.md"))
	broken := lint(root, false)
	if !hasSubstring(broken.Errors, "sources[") {
		t.Fatalf("expected a broken source error, got %v", broken.Errors)
	}

	writeFile(t, root, "docs/valid-source.md", "valid source\n")
	writeFile(t, root, "knowledge/overview.md", fmt.Sprintf(header, "../docs/valid-source.md"))
	_ = lint(root, true) // regenerate indexes for this fresh fixture
	valid := lint(root, false)
	if len(valid.Errors) != 0 {
		t.Fatalf("valid source reported as broken: %v", valid.Errors)
	}
}
