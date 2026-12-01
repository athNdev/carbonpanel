package main

import (
	"testing"
)

func writeADR(t *testing.T, root, name string) {
	t.Helper()
	writeFile(t, root, adrDir+"/"+name, "# ADR\n")
}

func TestADRNumberPrefixesUniquePass(t *testing.T) {
	root := t.TempDir()
	writeADR(t, root, "0001-example.md")
	writeADR(t, root, "0051-explicit-local-admin-oidc-linking.md")

	if errs := checkADRNumberPrefixes(root); len(errs) != 0 {
		t.Fatalf("unique ADR numbers reported errors: %v", errs)
	}
}

func TestADRNumberPrefixesHistoricalAllowlistPass(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{
		"0004-docker-locator.md",
		"0004-proxy-route-plans.md",
		"0004-world-data-seam.md",
		"0005-lifecycle-transitions.md",
		"0005-node-aware-file-access.md",
	} {
		writeADR(t, root, name)
	}

	if errs := checkADRNumberPrefixes(root); len(errs) != 0 {
		t.Fatalf("historical allowlisted duplicates reported errors: %v", errs)
	}
}

func TestLintAllowsHistoricalDuplicateADRNumbers(t *testing.T) {
	root := baseBundle(t)
	for _, name := range []string{
		"0004-docker-locator.md",
		"0004-proxy-route-plans.md",
		"0004-world-data-seam.md",
		"0005-lifecycle-transitions.md",
		"0005-node-aware-file-access.md",
	} {
		writeADR(t, root, name)
	}

	if r := lint(root, true); len(r.Errors) != 0 {
		t.Fatalf("historical allowlisted duplicates reported errors through lint: %v", r.Errors)
	}
}

func TestADRNumberPrefixesRejectsNewDuplicate(t *testing.T) {
	root := t.TempDir()
	writeADR(t, root, "0051-explicit-local-admin-oidc-linking.md")
	writeADR(t, root, "0051-different-slug.md")

	errs := checkADRNumberPrefixes(root)
	if !hasSubstring(errs, "duplicate ADR number 0051") {
		t.Fatalf("expected duplicate ADR number error, got %v", errs)
	}
}

func TestADRNumberPrefixesRejectsDuplicateWithHistoricalFile(t *testing.T) {
	root := t.TempDir()
	writeADR(t, root, "0004-docker-locator.md")
	writeADR(t, root, "0004-new-seam.md")

	errs := checkADRNumberPrefixes(root)
	if !hasSubstring(errs, "duplicate ADR number 0004") {
		t.Fatalf("expected duplicate ADR number error, got %v", errs)
	}
}

func TestADRNumberPrefixesRejectsUnexpectedFilenames(t *testing.T) {
	for _, name := range []string{
		"README.md",
		"0051.md",
		"adr-0051.md",
	} {
		root := t.TempDir()
		writeADR(t, root, name)

		errs := checkADRNumberPrefixes(root)
		if !hasSubstring(errs, "four-digit ADR number") {
			t.Fatalf("%s: expected a filename error, got %v", name, errs)
		}
	}
}

func TestLintRejectsDuplicateADRNumber(t *testing.T) {
	root := baseBundle(t)
	writeADR(t, root, "0060-first-slug.md")
	writeADR(t, root, "0060-second-slug.md")

	r := lint(root, true)
	if !hasSubstring(r.Errors, "duplicate ADR number 0060") {
		t.Fatalf("expected duplicate ADR number error through lint, got %v", r.Errors)
	}
}

func TestADRNumberPrefixesRejectsMissingDirectory(t *testing.T) {
	root := t.TempDir()

	errs := checkADRNumberPrefixes(root)
	if !hasSubstring(errs, adrDir+":") {
		t.Fatalf("expected a missing %s error, got %v", adrDir, errs)
	}
}

func TestADRNumberPrefixesRejectsSubdirectory(t *testing.T) {
	root := t.TempDir()
	writeADR(t, root, "0001-example.md")
	writeFile(t, root, adrDir+"/archive/0004-hidden.md", "# ADR\n")

	errs := checkADRNumberPrefixes(root)
	if !hasSubstring(errs, adrDir+"/archive: subdirectories are not supported") {
		t.Fatalf("expected a subdirectory error naming %s/archive, got %v", adrDir, errs)
	}
}

// The allowlist is a frozen historical boundary, not a general exemption list.
// Pin both the count and every name so an unused extra key or a deleted
// historical key fails loudly instead of leaving the suite green.
func TestHistoricalDuplicateADRsPinnedToExactHistoricalSet(t *testing.T) {
	expected := []string{
		"0004-docker-locator.md",
		"0004-proxy-route-plans.md",
		"0004-world-data-seam.md",
		"0005-lifecycle-transitions.md",
		"0005-node-aware-file-access.md",
	}

	if got, want := len(historicalDuplicateADRs), len(expected); got != want {
		t.Fatalf("historicalDuplicateADRs has %d keys, want exactly %d: %v", got, want, expected)
	}
	for _, name := range expected {
		if !historicalDuplicateADRs[name] {
			t.Errorf("historicalDuplicateADRs is missing historical filename %q", name)
		}
	}
}

// The allowlist only exempts duplicate groups, so it does not pin the five
// historical files. A solitary new ADR that reuses 0004 after every historical
// 0004 is gone is accepted; this test records that documented boundary so the
// comment and README cannot drift from the behaviour.
func TestADRNumberPrefixesAllowsSolitaryNumberAfterHistoricalFilesRemoved(t *testing.T) {
	root := t.TempDir()
	writeADR(t, root, "0004-replacement-seam.md")

	if errs := checkADRNumberPrefixes(root); len(errs) != 0 {
		t.Fatalf("expected a solitary replacement number to pass, got %v", errs)
	}
}
