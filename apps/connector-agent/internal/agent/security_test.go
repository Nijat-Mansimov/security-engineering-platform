package agent

import (
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The agent must never be able to execute commands (master prompt §9, ADR-0016).
// This test fails the build if any source file imports a process-spawning
// package or calls a process-spawning function.
func TestNoCommandExecution(t *testing.T) {
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	forbiddenImports := map[string]bool{"os/exec": true, "plugin": true, "unsafe": true, "net/rpc": true}
	forbiddenCalls := []string{"syscall.Exec", "syscall.ForkExec", "syscall.StartProcess", "os.StartProcess"}
	files := 0
	err = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "security_test.go") {
			return nil
		}
		files++
		parsed, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		for _, imp := range parsed.Imports {
			name := strings.Trim(imp.Path.Value, `"`)
			if forbiddenImports[name] {
				t.Errorf("%s imports forbidden package %s", path, name)
			}
		}
		src, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		for _, call := range forbiddenCalls {
			if strings.Contains(string(src), call) {
				t.Errorf("%s calls forbidden function %s", path, call)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if files < 10 {
		t.Fatalf("scanned only %d files", files)
	}
}
