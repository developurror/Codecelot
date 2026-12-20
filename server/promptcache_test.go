package main

import (
	"strings"
	"testing"
)

// Prompt cache markers ride only documented providers; everyone
// else gets the stable prefix and no extra fields to reject.
func TestApplyPromptCache(t *testing.T) {
	messages := func() []map[string]any {
		return []map[string]any{
			{"role": "system", "content": "stable prefix"},
			{"role": "user", "content": "fix it"},
		}
	}
	// OpenAI: stable key, same across rounds, differs by prefix.
	payload := map[string]any{"messages": messages()}
	applyPromptCache(payload, storedProvider{BaseURL: "https://api.openai.com/v1", Model: "gpt-x"}, "chat")
	key, _ := payload["prompt_cache_key"].(string)
	if !strings.HasPrefix(key, "codecelot-") {
		t.Fatalf("openai payload missing prompt_cache_key: %v", payload)
	}
	again := map[string]any{"messages": messages()}
	applyPromptCache(again, storedProvider{BaseURL: "https://api.openai.com/v1", Model: "gpt-x"}, "chat")
	if again["prompt_cache_key"] != key {
		t.Fatal("prompt_cache_key not stable across rounds")
	}
	// Anthropic via OpenRouter: cache_control on a copied system block;
	// the shared toolMessages stay plain text.
	shared := messages()
	payload = map[string]any{"messages": shared}
	applyPromptCache(payload, storedProvider{
		BaseURL: "https://openrouter.ai/api/v1", Model: "anthropic/claude-x",
	}, "chat")
	copied, _ := payload["messages"].([]map[string]any)
	blocks, _ := copied[0]["content"].([]map[string]any)
	if len(blocks) != 1 || blocks[0]["cache_control"] == nil {
		t.Fatalf("anthropic system block missing cache_control: %v", copied[0])
	}
	if shared[0]["content"] != "stable prefix" {
		t.Fatal("shared messages mutated by cache marker")
	}
	// Gemini/DeepSeek/local: implicit caching only, no fields added.
	for _, base := range []string{
		"https://generativelanguage.googleapis.com/v1beta/openai",
		"https://api.deepseek.com/v1",
		"http://localhost:11434/v1",
	} {
		payload = map[string]any{"messages": messages()}
		applyPromptCache(payload, storedProvider{BaseURL: base, Model: "m", Local: true}, "chat")
		if _, ok := payload["prompt_cache_key"]; ok {
			t.Fatalf("%s got prompt_cache_key", base)
		}
		if got := payload["messages"].([]map[string]any)[0]["content"]; got != "stable prefix" {
			t.Fatalf("%s system content rewritten: %v", base, got)
		}
	}
	if !promptCacheRejected(400, []byte(`{"error":"unknown field prompt_cache_key"}`)) {
		t.Fatal("cache rejection not detected")
	}
	if promptCacheRejected(429, []byte("rate limited")) {
		t.Fatal("429 misread as cache rejection")
	}
}

func TestProviderCachedTokens(t *testing.T) {
	cases := map[string]int{
		`{"usage":{"prompt_tokens":100,"prompt_tokens_details":{"cached_tokens":80}}}`: 80,
		`{"usage":{"input_tokens":100,"input_tokens_details":{"cached_tokens":70}}}`:   70,
		`{"usage":{"input_tokens":100,"cache_read_input_tokens":60}}`:                  60,
		`{"usage":{"prompt_tokens":100}}`:                                              0,
		`{"choices":[]}`:                                                               0,
	}
	for body, want := range cases {
		if got := providerCachedTokens([]byte(body)); got != want {
			t.Fatalf("providerCachedTokens(%s) = %d, want %d", body, got, want)
		}
	}
}
