package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

const adrDir = "docs/adr"

// Historical duplicates predate this guard. The allowlist is keyed by exact
// filename and is consulted only for a number used by two or more files: such
// a group passes only when every member is listed here. While any historical
// file for a number remains, a new ADR therefore cannot reuse that number. The
// check does not pin the historical files: if all files for a number are
// deleted, a solitary new ADR with that number is accepted. The key set is a
// frozen historical boundary pinned by test; do not add new exemptions here.
var historicalDuplicateADRs = map[string]bool{
	"0004-docker-locator.md":         true,
	"0004-proxy-route-plans.md":      true,
	"0004-world-data-seam.md":        true,
	"0005-lifecycle-transitions.md":  true,
	"0005-node-aware-file-access.md": true,
}

// ADR filenames are NNNN-slug.md. Fail closed on anything else rather than
// silently ignoring a file that could duplicate an existing number.
var adrFilenamePattern = regexp.MustCompile(`^([0-9]{4})-[^/]+\.md$`)

// checkADRNumberPrefixes rejects duplicate ADR numbers even when the complete
// filenames differ. It also rejects filenames that do not carry an explicit
// four-digit numeric prefix and any subdirectory under docs/adr, because the
// corpus is intentionally flat and a nested ADR would escape these checks.
func checkADRNumberPrefixes(root string) []string {
	dir := filepath.Join(root, filepath.FromSlash(adrDir))
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []string{fmt.Sprintf("%s: %v", adrDir, err)}
	}

	numbers := map[string][]string{}
	var errs []string
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() {
			errs = append(errs, fmt.Sprintf("%s/%s: subdirectories are not supported; keep ADRs flat in %s", adrDir, name, adrDir))
			continue
		}
		match := adrFilenamePattern.FindStringSubmatch(name)
		if match == nil {
			errs = append(errs, fmt.Sprintf("%s/%s: filename must start with a four-digit ADR number and a slug, for example 0051-example.md", adrDir, name))
			continue
		}
		numbers[match[1]] = append(numbers[match[1]], name)
	}

	for number, names := range numbers {
		if len(names) < 2 {
			continue
		}
		sort.Strings(names)
		allowed := true
		for _, name := range names {
			if !historicalDuplicateADRs[name] {
				allowed = false
				break
			}
		}
		if allowed {
			continue
		}
		errs = append(errs, fmt.Sprintf("%s: duplicate ADR number %s used by %s", adrDir, number, strings.Join(names, ", ")))
	}

	sort.Strings(errs)
	return errs
}
