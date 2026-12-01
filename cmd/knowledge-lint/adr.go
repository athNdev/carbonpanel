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
// filename so a new ADR can never reuse 0004 or 0005: a duplicate group passes
// only when every file in it is listed here.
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
// four-digit numeric prefix.
func checkADRNumberPrefixes(root string) []string {
	dir := filepath.Join(root, filepath.FromSlash(adrDir))
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []string{fmt.Sprintf("%s: %v", adrDir, err)}
	}

	numbers := map[string][]string{}
	var errs []string
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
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
