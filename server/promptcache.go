package main

// Explicit prompt-cache markers, only where a provider documents
// support. Everyone else already gets implicit prefix caching from
// the stable prefix order (system, skills, tools, context, history)
// and must not receive fields they might reject:
//
//   - OpenAI (api.openai.com): automatic prefix caching; a stable
//     prompt_cache_key improves routing to the cached prefix. The
//     key hashes the system text, so rounds of one turn share it and
//     different instructions do not collide.
//   - Anthropic models via OpenRouter / api.anthropic.com (chat
//     style): cache_control ephemeral on the system block caches
//     system+skills; tool definitions ride after it uncached, which
//     is why the core tool set shrank instead.
//   - Gemini / DeepSeek / others: implicit caching only, no fields.
//
// A rejection is remembered per provider+model and the round retries
// without markers (see handleChat): cache is a discount, never a
// dependency.

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strings"
	"sync"
)

var promptCacheUnsupported = struct {
	sync.Mutex
	keys map[string]bool
}{keys: map[string]bool{}}

func promptCacheKnownUnsupported(provider storedProvider) bool {
	promptCacheUnsupported.Lock()
	defer promptCacheUnsupported.Unlock()
	return promptCacheUnsupported.keys[structuredMemoryKey(provider)]
}

func rememberPromptCacheUnsupported(provider storedProvider) {
	promptCacheUnsupported.Lock()
	defer promptCacheUnsupported.Unlock()
	promptCacheUnsupported.keys[structuredMemoryKey(provider)] = true
}

// promptCacheRejected reports a 400/422 blaming the cache fields.
func promptCacheRejected(status int, data []byte) bool {
	if status != http.StatusBadRequest && status != http.StatusUnprocessableEntity {
		return false
	}
	text := strings.ToLower(string(data))
	return strings.Contains(text, "prompt_cache") ||
		strings.Contains(text, "cache_control") ||
		strings.Contains(text, "cache control")
}

func providerHost(provider storedProvider) string {
	parsed, err := parseProviderBaseURL(provider.BaseURL, true)
	if err != nil {
		return ""
	}
	return strings.ToLower(parsed.Hostname())
}

// applyPromptCache adds the marker for this provider, in place.
// payload is the chat or responses request about to be sent; the
// first system message / instructions carry the stable prefix.
func applyPromptCache(payload map[string]any, provider storedProvider, apiStyle string) {
	if promptCacheKnownUnsupported(provider) {
		return
	}
	host := providerHost(provider)
	switch {
	case host == "api.openai.com":
		prefix := ""
		if apiStyle == "responses" {
			prefix, _ = payload["instructions"].(string)
		} else if messages, ok := payload["messages"].([]map[string]any); ok && len(messages) > 0 {
			prefix, _ = messages[0]["content"].(string)
		}
		if prefix == "" {
			return
		}
		sum := sha256.Sum256([]byte(prefix))
		payload["prompt_cache_key"] = "codecelot-" + hex.EncodeToString(sum[:8])
	case (host == "openrouter.ai" || strings.HasSuffix(host, ".openrouter.ai") ||
		host == "api.anthropic.com") &&
		strings.Contains(strings.ToLower(provider.Model), "claude") &&
		apiStyle != "responses":
		messages, ok := payload["messages"].([]map[string]any)
		if !ok || len(messages) == 0 || messages[0]["role"] != "system" {
			return
		}
		text, ok := messages[0]["content"].(string)
		if !ok || text == "" {
			return
		}
		// Copy: toolMessages is shared across rounds/fallbacks and
		// must stay plain text for other providers.
		copied := make([]map[string]any, len(messages))
		copy(copied, messages)
		first := map[string]any{"role": "system", "content": []map[string]any{
			{"type": "text", "text": text,
				"cache_control": map[string]any{"type": "ephemeral"}},
		}}
		copied[0] = first
		payload["messages"] = copied
	}
}

// stringSet is a small helper for definition rendering.
func stringSet(names []string) map[string]bool {
	set := map[string]bool{}
	for _, name := range names {
		set[name] = true
	}
	return set
}
