package main

// Agent preview proxy: a dev server started in the agent container binds
// localhost inside that container, so neither the browser nor this server
// can reach it directly. The sidecar (same container) forwards to that
// localhost port; this handler forwards to the sidecar. Two entry points:
//
//   - Host route: agent-preview-<port>.localhost:<codecelot port>/...
//     Root path is preserved, so apps with absolute asset URLs and HMR
//     websockets (Vite) work in a separate window or an embedded frame.
//   - Path route: /api/agent-preview/<port>/... for simple apps. Absolute
//     asset URLs escape the prefix, so the host route is preferred.
//
// Guard: only ports 1024-65535 except 8090, only the fixed agent sidecar
// target. Port 8090 is the sidecar itself: previewing it would hand the
// caller its control API. This never proxies to an address the caller picks.

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

var agentPreviewHostPattern = regexp.MustCompile(`^agent-preview-(\d{1,5})\.localhost$`)

// agentSidecarPort is the sidecar control API inside the agent container;
// a preview of it would proxy straight to that API, so it is refused.
const agentSidecarPort = 8090

// parseAgentPreviewPort accepts only unprivileged TCP ports, never the
// sidecar's own control port.
func parseAgentPreviewPort(raw string) (int, error) {
	port, err := strconv.Atoi(raw)
	if err != nil || port < 1024 || port > 65535 {
		return 0, fmt.Errorf("agent preview port must be between 1024 and 65535")
	}
	if port == agentSidecarPort {
		return 0, fmt.Errorf("agent preview port %d is the agent sidecar control API and is refused", port)
	}
	return port, nil
}

// agentPreviewHostPort reads the port from an agent-preview-<port>.localhost
// Host header, with or without the Codecelot server port attached.
func agentPreviewHostPort(host string) (int, bool) {
	name := host
	if split, _, err := net.SplitHostPort(host); err == nil {
		name = split
	}
	match := agentPreviewHostPattern.FindStringSubmatch(strings.ToLower(name))
	if match == nil {
		return 0, false
	}
	port, err := parseAgentPreviewPort(match[1])
	return port, err == nil
}

// agentPreviewProxy builds the reverse proxy to the sidecar preview
// endpoint for one dev-server port. rest is the app path to preserve.
func agentPreviewProxy(port int, rest string) *httputil.ReverseProxy {
	base, err := url.Parse(agentURL())
	if err != nil || base.Host == "" {
		base = &url.URL{Scheme: "http", Host: "agent:8090"}
	}
	target := &url.URL{
		Scheme: "http",
		Host:   base.Host,
		Path:   fmt.Sprintf("/preview/%d%s", port, rest),
	}
	proxy := &httputil.ReverseProxy{
		// Flush immediately so HMR events and streamed responses are not held.
		FlushInterval: -1,
		Director: func(request *http.Request) {
			request.URL.Scheme = target.Scheme
			request.URL.Host = target.Host
			request.URL.Path = target.Path
			request.URL.RawPath = ""
			// Dev servers (Vite) check the Host header; present the
			// localhost address they bound, not the preview subdomain.
			request.Host = fmt.Sprintf("localhost:%d", port)
		},
	}
	proxy.ModifyResponse = func(reply *http.Response) error {
		// The embedded frame is a local preview of the user's own app;
		// frame-blocking headers would leave it blank for no gain here.
		reply.Header.Del("X-Frame-Options")
		if policy := reply.Header.Get("Content-Security-Policy"); policy != "" {
			kept := []string{}
			for _, directive := range strings.Split(policy, ";") {
				if !strings.HasPrefix(strings.TrimSpace(directive), "frame-ancestors") {
					kept = append(kept, strings.TrimSpace(directive))
				}
			}
			reply.Header.Set("Content-Security-Policy", strings.Join(kept, "; "))
		}
		return nil
	}
	proxy.ErrorHandler = func(response http.ResponseWriter, request *http.Request, err error) {
		response.Header().Set("Content-Type", "text/plain; charset=utf-8")
		response.WriteHeader(http.StatusBadGateway)
		fmt.Fprintf(response,
			"Agent preview on port %d is not answering.\n\n"+
				"Start the dev command in Codecelot first and check its card and logs. "+
				"If the app bound a different port, open the preview for that port. "+
				"The agent container must be running (docker compose --profile agent up).\n", port)
	}
	return proxy
}

// handleAgentPreview serves the path route /api/agent-preview/<port>/...
func (config serverConfig) handleAgentPreview(response http.ResponseWriter, request *http.Request) {
	rest := strings.TrimPrefix(request.URL.Path, "/api/agent-preview/")
	portText, appPath, _ := strings.Cut(rest, "/")
	port, err := parseAgentPreviewPort(portText)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	agentPreviewProxy(port, "/"+appPath).ServeHTTP(response, request)
}

// withAgentPreviewHost routes agent-preview-<port>.localhost requests to
// the preview proxy with the app path untouched; everything else goes to
// the normal handler.
func withAgentPreviewHost(next http.Handler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if port, ok := agentPreviewHostPort(request.Host); ok {
			agentPreviewProxy(port, request.URL.Path).ServeHTTP(response, request)
			return
		}
		// A preview-shaped host with a refused port (8090, privileged)
		// must not fall through to the UI/API handler either.
		name := request.Host
		if split, _, err := net.SplitHostPort(name); err == nil {
			name = split
		}
		if agentPreviewHostPattern.MatchString(strings.ToLower(name)) {
			writeError(response, http.StatusBadRequest,
				fmt.Errorf("agent preview port in host %q is refused", request.Host))
			return
		}
		next.ServeHTTP(response, request)
	})
}
