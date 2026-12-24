package main

// Proxy to the agent container. The agent sidecar is only reachable on the
// internal compose network; the browser never talks to it directly. When
// the agent profile is not running, every endpoint says so plainly.

import (
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

const agentNotRunning = "agent container not running: start it with docker compose --profile agent up"

// agentURL is where the sidecar lives; compose sets it to the service name.
func agentURL() string {
	if url := os.Getenv("CODECELOT_AGENT_URL"); url != "" {
		return strings.TrimSuffix(url, "/")
	}
	return "http://agent:8090"
}

// proxyAgent forwards one request to the sidecar and streams the reply
// back, flushing as it arrives so ACP events reach the chat live.
func (config serverConfig) proxyAgent(response http.ResponseWriter, request *http.Request, agentPath string) {
	target := agentURL() + agentPath
	if request.URL.RawQuery != "" {
		target += "?" + request.URL.RawQuery
	}
	upstream, err := http.NewRequestWithContext(request.Context(), request.Method, target, request.Body)
	if err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	upstream.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 15 * time.Minute}
	reply, err := client.Do(upstream)
	if err != nil {
		writeError(response, http.StatusBadGateway, errAgentDown{err})
		return
	}
	defer reply.Body.Close()
	response.Header().Set("Content-Type", reply.Header.Get("Content-Type"))
	response.WriteHeader(reply.StatusCode)
	flusher, _ := response.(http.Flusher)
	buffer := make([]byte, 4096)
	for {
		count, readErr := reply.Body.Read(buffer)
		if count > 0 {
			_, _ = response.Write(buffer[:count])
			if flusher != nil {
				flusher.Flush()
			}
		}
		if readErr == io.EOF {
			return
		}
		if readErr != nil {
			return
		}
	}
}

type errAgentDown struct{ cause error }

func (err errAgentDown) Error() string { return agentNotRunning }

func (config serverConfig) handleAgentHealth(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/health")
}

// handleAgentLsp forwards one language-server action (diagnostics,
// completion, hover, definition, references, rename, code actions) to the sidecar, where the servers
// run inside the agent container boundary.
func (config serverConfig) handleAgentLsp(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/lsp")
}

// handleAgentEslint forwards one ESLint run (diagnostics, or the
// opt-in fix-dry-run) to the sidecar, where the project's own ESLint
// runs inside the agent container boundary.
func (config serverConfig) handleAgentEslint(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/eslint")
}

// handleAgentProjectTools forwards one explicit Prettier/Biome/
// Stylelint run to the sidecar, where the project's own tool runs
// inside the agent container boundary.
func (config serverConfig) handleAgentProjectTools(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/project-tools")
}

// handleAgentPureBlocks forwards one pure TS/Vue block batch to the
// sidecar, where the function is purity-checked, transpiled, and run
// on JSON inputs inside the agent container boundary.
func (config serverConfig) handleAgentPureBlocks(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/pure-blocks")
}

func (config serverConfig) handleAgentPrompt(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/acp/prompt")
}

func (config serverConfig) handleAgentRun(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/run")
}

func (config serverConfig) handleAgentCheckpoints(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/checkpoints")
}

func (config serverConfig) handleAgentCheckpointRestore(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/checkpoints/restore")
}

// handleAgentCheckpointDiff forwards the checkpoint diff request: what
// changed since one checkpoint, per file, with unified diffs.
func (config serverConfig) handleAgentCheckpointDiff(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/checkpoints/diff")
}

func (config serverConfig) handleAgentProcessStart(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/process/start")
}

func (config serverConfig) handleAgentProcessWatch(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/process/watch")
}

func (config serverConfig) handleAgentProcessStop(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/process/stop")
}

// handleAgentCliModules lists CLI binaries installed into the agent
// home (Build tab CLI modules), proxied from the sidecar.
func (config serverConfig) handleAgentCliModules(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/cli-modules")
}

func (config serverConfig) handleAgentProcessList(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/process")
}

// handleAgentPreviewEvents forwards the sidecar's preview request ring
// buffer, which the UI polls to light graph blocks live.
func (config serverConfig) handleAgentPreviewEvents(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/preview-events")
}

// handleAgentCaptureArm forwards the UI arming live capture for a
// running project's preview port.
func (config serverConfig) handleAgentCaptureArm(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/capture/arm")
}

// Interactive terminal sessions run in the agent container only. The
// stream is NDJSON (status, replayed output, live output/exit); the
// proxy flushes each chunk, and the UI reconnects with its last
// sequence number when a stream ends.
func (config serverConfig) handleAgentTerminalStart(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/terminal/start")
}

func (config serverConfig) handleAgentTerminalList(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/terminal")
}

func (config serverConfig) handleAgentTerminalStream(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/terminal/stream")
}

func (config serverConfig) handleAgentTerminalInput(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/terminal/input")
}

func (config serverConfig) handleAgentTerminalResize(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/terminal/resize")
}

func (config serverConfig) handleAgentTerminalStop(response http.ResponseWriter, request *http.Request) {
	config.proxyAgent(response, request, "/terminal/stop")
}
