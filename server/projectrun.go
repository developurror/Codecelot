package main

// Project monitor: is the user's app answering on localhost? The browser
// cannot always tell (mixed content, CORS), so the server polls. Guard:
// only localhost-style hosts, ever. This endpoint must never become a
// way to probe the LAN or the internet from inside the container.

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// monitorHosts are the only hosts the health poll may contact.
var monitorHosts = map[string]bool{
	"localhost":            true,
	"127.0.0.1":            true,
	"::1":                  true,
	"host.docker.internal": true,
}

// validateMonitorURL accepts only http(s) URLs on localhost-style hosts,
// with no credentials. Returns the parsed URL.
func validateMonitorURL(raw string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return nil, fmt.Errorf("not a valid URL")
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return nil, fmt.Errorf("monitor URL must start with http:// or https://")
	}
	if parsed.User != nil {
		return nil, fmt.Errorf("monitor URL must not contain a user name or password")
	}
	if !monitorHosts[strings.ToLower(parsed.Hostname())] {
		return nil, fmt.Errorf("monitor only watches localhost addresses, not %q", parsed.Hostname())
	}
	return parsed, nil
}

// monitorCandidates expands a localhost URL into addresses to try. Inside
// the Codecelot container, localhost is Codecelot itself; the user's app
// runs on the host, reachable as host.docker.internal. Outside Docker
// that name does not resolve, so plain localhost is the fallback.
func monitorCandidates(parsed *url.URL) []string {
	host := strings.ToLower(parsed.Hostname())
	if host == "host.docker.internal" {
		return []string{parsed.String()}
	}
	viaHost := *parsed
	viaHost.Host = "host.docker.internal"
	if port := parsed.Port(); port != "" {
		viaHost.Host += ":" + port
	}
	return []string{viaHost.String(), parsed.String()}
}

// handleProjectHealth polls one localhost URL and reports up/down.
func (config serverConfig) handleProjectHealth(response http.ResponseWriter, request *http.Request) {
	parsed, err := validateMonitorURL(request.URL.Query().Get("url"))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	writeJSON(response, http.StatusOK, checkProjectHealth(parsed))
}

// checkProjectHealth reports HTTP status and latency for one validated
// localhost URL. Any HTTP answer counts as up; redirects are reported,
// not followed, so a redirect cannot smuggle the poll elsewhere. The
// monitor_health agent tool shares this with the Monitor tab.
func checkProjectHealth(parsed *url.URL) map[string]any {
	client := &http.Client{
		Timeout: 3 * time.Second,
		CheckRedirect: func(next *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	var lastErr error
	for _, candidate := range monitorCandidates(parsed) {
		started := time.Now()
		reply, err := client.Get(candidate)
		if err != nil {
			lastErr = err
			continue
		}
		reply.Body.Close()
		return map[string]any{
			"up":         true,
			"status":     reply.StatusCode,
			"latencyMs":  time.Since(started).Milliseconds(),
			"checkedUrl": candidate,
		}
	}
	return map[string]any{
		"up":    false,
		"error": fmt.Sprintf("no answer from %s (%v)", parsed.String(), lastErr),
	}
}
