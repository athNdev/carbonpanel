// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package services

import (
	"go/ast"
	"go/parser"
	"go/token"
	"testing"
)

// Every successful StartServer/RestartServer response must retire the
// next-restart undo handle first. Finish is the only signal that the committed
// rollback is no longer needed, and the handle is local to these handlers, so
// a response that skips it leaves the lifecycle contract inconsistent in a way
// no behavioral caller can observe. Check the source shape instead of standing
// up a Docker lifecycle harness.
func TestLifecycleSuccessResponsesFinishNextRestartUndo(t *testing.T) {
	fset := token.NewFileSet()
	source, err := parser.ParseFile(fset, "server.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}

	checked := 0
	for _, name := range []string{"StartServer", "RestartServer"} {
		fn := findServiceFunc(source, name)
		if fn == nil {
			t.Fatalf("%s: handler not found; the check is stale", name)
		}
		responses := 0
		ast.Inspect(fn.Body, func(node ast.Node) bool {
			block, ok := node.(*ast.BlockStmt)
			if !ok {
				return true
			}
			for i, stmt := range block.List {
				if !isSuccessResponseReturn(stmt) {
					continue
				}
				responses++
				checked++
				if i == 0 || !isUndoFinish(block.List[i-1]) {
					line := fset.Position(stmt.Pos()).Line
					t.Errorf("%s: successful response at server.go:%d must directly follow undoFiles.Finish()", name, line)
				}
			}
			return true
		})
		if responses == 0 {
			t.Fatalf("%s: no successful response returns found; the check is stale", name)
		}
	}
	if checked == 0 {
		t.Fatal("no successful lifecycle responses checked")
	}
}

func findServiceFunc(source *ast.File, name string) *ast.FuncDecl {
	for _, decl := range source.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if ok && fn.Recv != nil && fn.Name.Name == name {
			return fn
		}
	}
	return nil
}

// isSuccessResponseReturn matches `return connect.NewResponse(...), nil`.
func isSuccessResponseReturn(stmt ast.Stmt) bool {
	ret, ok := stmt.(*ast.ReturnStmt)
	if !ok || len(ret.Results) != 2 {
		return false
	}
	nilResult, ok := ret.Results[1].(*ast.Ident)
	if !ok || nilResult.Name != "nil" {
		return false
	}
	call, ok := ret.Results[0].(*ast.CallExpr)
	if !ok {
		return false
	}
	fn, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || fn.Sel.Name != "NewResponse" {
		return false
	}
	pkg, ok := fn.X.(*ast.Ident)
	return ok && pkg.Name == "connect"
}

func isUndoFinish(stmt ast.Stmt) bool {
	expr, ok := stmt.(*ast.ExprStmt)
	if !ok {
		return false
	}
	call, ok := expr.X.(*ast.CallExpr)
	if !ok || len(call.Args) != 0 {
		return false
	}
	fn, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || fn.Sel.Name != "Finish" {
		return false
	}
	handle, ok := fn.X.(*ast.Ident)
	return ok && handle.Name == "undoFiles"
}
