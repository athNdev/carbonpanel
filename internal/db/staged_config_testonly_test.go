// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package db

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// TestUnfencedStageServerConfigUpdateRemainsTestOnly keeps the reviewed-batch
// fence in the production path. StageServerConfigUpdate deliberately skips the
// revision check so fixtures can seed batches; a production caller would let a
// stale read retarget a concurrent window again, so only _test.go files may use
// it. StageServerConfigUpdateExpectingRevision is the production entry point.
func TestUnfencedStageServerConfigUpdateRemainsTestOnly(t *testing.T) {
	_, sourceFile, _, ok := runtime.Caller(0)
	require.True(t, ok, "locate the test source")
	root := filepath.Dir(sourceFile)
	for {
		if _, err := os.Stat(filepath.Join(root, "go.mod")); err == nil {
			break
		}
		parent := filepath.Dir(root)
		require.NotEqual(t, parent, root, "find the repository root above %s", sourceFile)
		root = parent
	}

	var offenders []string
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			switch entry.Name() {
			case ".git", "node_modules", "tmp", "vendor", "web":
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		parsed, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(parsed, func(node ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok {
				return true
			}
			selector, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || selector.Sel.Name != "StageServerConfigUpdate" {
				return true
			}
			rel, err := filepath.Rel(root, path)
			if err != nil {
				rel = path
			}
			offenders = append(offenders, rel)
			return true
		})
		return nil
	})
	require.NoError(t, err)
	require.Empty(t, offenders,
		"production code must stage through StageServerConfigUpdateExpectingRevision; unfenced callers: %v", offenders)
}
