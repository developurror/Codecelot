// Command codecelot-server is the standalone Codecelot backend: it serves the
// built web UI and a small project-file API confined to one project folder.
// Standard library only, on purpose: this is coordination work, not compute.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// maxFileBytes caps one file read/write so a stray huge file cannot wedge
// the editor. Raise it when real projects prove they need more.
const maxFileBytes = 2 << 20 // 2 MiB

// maxListedFiles caps the file listing for the same reason.
const maxListedFiles = 5000

type serverConfig struct {
	projectRoot string
	webRoot     string
	address     string
}

func main() {
	config, err := loadConfig()
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	handler := newHandler(config)
	log.Printf("Codecelot standalone listening on %s, project folder %s", config.address, config.projectRoot)
	log.Fatal(http.ListenAndServe(config.address, handler))
}

// loadConfig reads environment configuration and checks the project folder
// exists. Defaults make `go run .` from server/ open the Todo example.
func loadConfig() (serverConfig, error) {
	projectRoot := os.Getenv("CODECELOT_PROJECT_ROOT")
	if projectRoot == "" {
		projectRoot = firstExistingDir("../examples/todo-crud", "examples/todo-crud")
	}
	absoluteRoot, err := filepath.Abs(projectRoot)
	if err != nil {
		return serverConfig{}, err
	}
	info, err := os.Stat(absoluteRoot)
	if err != nil {
		return serverConfig{}, fmt.Errorf("project folder: %w", err)
	}
	if !info.IsDir() {
		return serverConfig{}, fmt.Errorf("project folder %s is not a directory", absoluteRoot)
	}

	webRoot := os.Getenv("CODECELOT_WEB_ROOT")
	if webRoot == "" {
		webRoot = firstExistingDir("../dist", "dist")
	}
	absoluteWebRoot, err := filepath.Abs(webRoot)
	if err != nil {
		return serverConfig{}, err
	}

	address := os.Getenv("CODECELOT_ADDR")
	if address == "" {
		address = ":8080"
	}
	return serverConfig{projectRoot: absoluteRoot, webRoot: absoluteWebRoot, address: address}, nil
}

// firstExistingDir returns the first candidate that exists, else the first
// candidate so the error message names the expected place.
func firstExistingDir(candidates ...string) string {
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
	}
	return candidates[0]
}

func newHandler(config serverConfig) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", config.handleHealth)
	mux.HandleFunc("GET /api/files", config.handleListFiles)
	mux.HandleFunc("GET /api/file", config.handleReadFile)
	mux.HandleFunc("PUT /api/file", config.handleWriteFile)
	mux.HandleFunc("/", config.handleWebUI)
	return mux
}

func (config serverConfig) handleHealth(response http.ResponseWriter, request *http.Request) {
	writeJSON(response, http.StatusOK, map[string]string{
		"status":  "ok",
		"project": filepath.Base(config.projectRoot),
	})
}

// handleListFiles returns project-relative file paths, skipping dependency
// and VCS folders that are never part of the editable project view.
func (config serverConfig) handleListFiles(response http.ResponseWriter, request *http.Request) {
	files := []string{}
	walkErr := filepath.WalkDir(config.projectRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			if entry.Name() == "node_modules" || entry.Name() == ".git" {
				return filepath.SkipDir
			}
			return nil
		}
		relativePath, err := filepath.Rel(config.projectRoot, path)
		if err != nil {
			return err
		}
		files = append(files, filepath.ToSlash(relativePath))
		if len(files) >= maxListedFiles {
			return fs.SkipAll
		}
		return nil
	})
	if walkErr != nil {
		writeError(response, http.StatusInternalServerError, walkErr)
		return
	}
	sort.Strings(files)
	writeJSON(response, http.StatusOK, map[string]any{"files": files})
}

func (config serverConfig) handleReadFile(response http.ResponseWriter, request *http.Request) {
	absolutePath, err := resolveProjectPath(config.projectRoot, request.URL.Query().Get("path"))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	content, err := readLimitedFile(absolutePath)
	if err != nil {
		writeError(response, statusForFileError(err), err)
		return
	}
	response.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = response.Write(content)
}

func (config serverConfig) handleWriteFile(response http.ResponseWriter, request *http.Request) {
	absolutePath, err := resolveProjectPath(config.projectRoot, request.URL.Query().Get("path"))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	content, err := io.ReadAll(io.LimitReader(request.Body, maxFileBytes+1))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if len(content) > maxFileBytes {
		writeError(response, http.StatusRequestEntityTooLarge, errors.New("file is larger than the 2 MiB editor limit"))
		return
	}
	if err := os.MkdirAll(filepath.Dir(absolutePath), 0o755); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	// Re-resolve after creating folders: a freshly created path must still be
	// inside the project (guards against a symlink planted mid-request).
	absolutePath, err = resolveProjectPath(config.projectRoot, request.URL.Query().Get("path"))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if err := os.WriteFile(absolutePath, content, 0o644); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"written": len(content)})
}

// handleWebUI serves the built frontend, falling back to index.html for
// client-side routes. Without a build it says so plainly instead of 404ing.
func (config serverConfig) handleWebUI(response http.ResponseWriter, request *http.Request) {
	indexPath := filepath.Join(config.webRoot, "index.html")
	if _, err := os.Stat(indexPath); err != nil {
		response.Header().Set("Content-Type", "text/plain; charset=utf-8")
		fmt.Fprintln(response, "Codecelot standalone server is running, but the web UI is not built yet.")
		fmt.Fprintln(response, "Run `npm install && npm run build` in the repo root, then reload.")
		fmt.Fprintln(response, "The API is available at /api/health and /api/files.")
		return
	}
	requestedPath := filepath.Join(config.webRoot, filepath.FromSlash(request.URL.Path))
	if info, err := os.Stat(requestedPath); err == nil && !info.IsDir() &&
		strings.HasPrefix(requestedPath, config.webRoot+string(filepath.Separator)) {
		http.ServeFile(response, request, requestedPath)
		return
	}
	http.ServeFile(response, request, indexPath)
}

// resolveProjectPath is the one confinement gate every file request routes
// through. It turns a project-relative path into an absolute path and
// refuses anything that would land outside the project root: absolute
// paths, ".." traversal, and symlinks pointing out.
func resolveProjectPath(projectRoot string, requestedPath string) (string, error) {
	if requestedPath == "" {
		return "", errors.New("missing path")
	}
	if filepath.IsAbs(requestedPath) || strings.HasPrefix(requestedPath, "/") {
		return "", errors.New("path must be relative to the project folder")
	}
	cleanedPath := filepath.Clean(filepath.FromSlash(requestedPath))
	absolutePath := filepath.Join(projectRoot, cleanedPath)
	if !isInsideDir(projectRoot, absolutePath) {
		return "", errors.New("path escapes the project folder")
	}

	// Resolve symlinks on the deepest existing ancestor, then re-check: a
	// symlink inside the project must not smuggle writes outside it.
	existingAncestor := absolutePath
	for {
		if _, err := os.Lstat(existingAncestor); err == nil {
			break
		}
		parent := filepath.Dir(existingAncestor)
		if parent == existingAncestor {
			break
		}
		existingAncestor = parent
	}
	resolvedAncestor, err := filepath.EvalSymlinks(existingAncestor)
	if err != nil {
		return "", err
	}
	resolvedRoot, err := filepath.EvalSymlinks(projectRoot)
	if err != nil {
		return "", err
	}
	if !isInsideDir(resolvedRoot, resolvedAncestor) && resolvedAncestor != resolvedRoot {
		return "", errors.New("path escapes the project folder through a symlink")
	}
	// Rebuild the tail below the resolved ancestor so the returned path is
	// the real location, still inside the resolved root.
	tail, err := filepath.Rel(existingAncestor, absolutePath)
	if err != nil {
		return "", err
	}
	finalPath := filepath.Join(resolvedAncestor, tail)
	if !isInsideDir(resolvedRoot, finalPath) {
		return "", errors.New("path escapes the project folder")
	}
	return finalPath, nil
}

// isInsideDir reports whether path is strictly below dir.
func isInsideDir(dir string, path string) bool {
	relativePath, err := filepath.Rel(dir, path)
	if err != nil {
		return false
	}
	return relativePath != "." &&
		relativePath != ".." &&
		!strings.HasPrefix(relativePath, ".."+string(filepath.Separator))
}

// readLimitedFile reads a file, refusing anything over the editor limit.
func readLimitedFile(absolutePath string) ([]byte, error) {
	file, err := os.Open(absolutePath)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	content, err := io.ReadAll(io.LimitReader(file, maxFileBytes+1))
	if err != nil {
		return nil, err
	}
	if len(content) > maxFileBytes {
		return nil, errors.New("file is larger than the 2 MiB editor limit")
	}
	return content, nil
}

func statusForFileError(err error) int {
	if errors.Is(err, fs.ErrNotExist) {
		return http.StatusNotFound
	}
	return http.StatusInternalServerError
}

func writeJSON(response http.ResponseWriter, status int, value any) {
	response.Header().Set("Content-Type", "application/json")
	response.WriteHeader(status)
	_ = json.NewEncoder(response).Encode(value)
}

func writeError(response http.ResponseWriter, status int, err error) {
	writeJSON(response, status, map[string]string{"error": err.Error()})
}
