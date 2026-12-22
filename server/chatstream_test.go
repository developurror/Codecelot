package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Streaming direct turn: SSE deltas and split tool-call arguments fold
// into the tool loop, tool events stream live, and the final done
// event carries reply, proposals, badge, and summed measured usage.
func TestChatStreamingToolLoopAndFinalBadge(t *testing.T) {
	_, handler := readToolFixture(t)
	bodies := []string{}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodies = append(bodies, string(body))
		response.Header().Set("Content-Type", "text/event-stream")
		flusher := response.(http.Flusher)
		write := func(line string) {
			_, _ = response.Write([]byte(line + "\n\n"))
			flusher.Flush()
		}
		if len(bodies) == 1 {
			write(`data: {"choices":[{"delta":{"content":"Checking "}}]}`)
			write(`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","type":"function","function":{"name":"read_block","arguments":"{\"name\":\"load"},"extra_content":{"google":{"thought_signature":"sig-stream"}}}]}}]}`)
			write(`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"Feed\",\"file\":\"main.js\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":100,"completion_tokens":10,"total_tokens":110}}`)
			write(`data: [DONE]`)
			return
		}
		write(`data: {"choices":[{"delta":{"content":"loadFeed calls "}}]}`)
		write(`data: {"choices":[{"delta":{"content":"fetchPage.\n` + "```json" + `\n{\"proposals\":[{\"title\":\"Add\",\"file\":\"main.js\",\"newCode\":\"const x = 1;\"}]}\n` + "```" + `"}}]}`)
		write(`data: {"choices":[],"usage":{"prompt_tokens":200,"completion_tokens":20,"total_tokens":220}}`)
		write(`data: [DONE]`)
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"stream-model","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"stream-model","tier":"standard","task":"chat","project":"demo","stream":true,` +
		`"messages":[{"role":"user","content":"what does loadFeed call?"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK {
		t.Fatalf("stream chat: %d %s", recorder.Code, recorder.Body.String())
	}
	if contentType := recorder.Header().Get("Content-Type"); !strings.Contains(contentType, "application/x-ndjson") {
		t.Fatalf("stream content type %q", contentType)
	}
	if len(bodies) != 2 || !strings.Contains(bodies[0], `"stream":true`) ||
		!strings.Contains(bodies[0], `"include_usage":true`) {
		t.Fatalf("provider stream request: %v", bodies)
	}
	if !strings.Contains(bodies[1], "sig-stream") || !strings.Contains(bodies[1], "fetchPage") {
		t.Fatalf("tool result replay missing signature/result: %s", bodies[1])
	}
	text := recorder.Body.String()
	for _, want := range []string{
		`"type":"start"`, `"text":"Checking "`, `"type":"delta"`,
		`"status":"running"`, `"name":"read_block"`, `"status":"completed"`,
		`"text":"loadFeed calls "`,
		`"type":"done"`, `"reply":"loadFeed calls fetchPage."`,
		`"const x = 1;"`, `"answeredBy"`, `"totalTokens":330`, `"streamed":true`,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("stream missing %q: %s", want, text)
		}
	}
	// The proposal fence is held back live; it only becomes a card.
	if strings.Contains(text, `"text":"fetchPage.\n`+"```json") {
		t.Fatalf("proposal fence streamed live: %s", text)
	}
	deltaAt := strings.Index(text, `"type":"delta"`)
	toolAt := strings.Index(text, `"status":"running"`)
	doneAt := strings.Index(text, `"type":"done"`)
	if !(deltaAt >= 0 && deltaAt < toolAt && toolAt < doneAt) {
		t.Fatalf("stream event order delta=%d tool=%d done=%d", deltaAt, toolAt, doneAt)
	}
}

// Capacity failure while streaming walks the fallback chain and says
// so live; the answering model's badge names the fallback.
func TestChatStreamingCapacityFallback(t *testing.T) {
	handler, _ := providerTestHandler(t)
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		if strings.Contains(string(body), `"model":"busy-model"`) {
			response.Header().Set("Retry-After", "30")
			response.WriteHeader(http.StatusServiceUnavailable)
			_, _ = response.Write([]byte(`{"error":{"message":"model overloaded"}}`))
			return
		}
		response.Header().Set("Content-Type", "text/event-stream")
		_, _ = response.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"Light answer.\"}}]}\n\ndata: [DONE]\n\n"))
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"busy-model","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"busy-model","tier":"standard","stream":true,` +
		`"fallbacks":[{"providerId":"fake","model":"light-model","tier":"light"}],` +
		`"messages":[{"role":"user","content":"hello"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	text := recorder.Body.String()
	for _, want := range []string{
		`"type":"attempt"`, `"model":"busy-model"`, `"text":"Light answer."`,
		`"type":"done"`, `"model":"light-model"`, `"fallbackNote":"Answered by light-model`,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("fallback stream missing %q: %s", want, text)
		}
	}
}

// A provider that rejects streaming gets one plain retry in the same
// turn; the reply still lands through the done event.
func TestChatStreamingRejectedRetriesPlain(t *testing.T) {
	handler, _ := providerTestHandler(t)
	calls := 0
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		calls++
		response.Header().Set("Content-Type", "application/json")
		if strings.Contains(string(body), `"stream":true`) {
			response.WriteHeader(http.StatusBadRequest)
			_, _ = response.Write([]byte(`{"error":{"message":"stream is not supported by this model"}}`))
			return
		}
		_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Plain answer."}}]}`))
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"no-stream-model","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"no-stream-model","stream":true,` +
		`"messages":[{"role":"user","content":"hello"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	text := recorder.Body.String()
	if calls != 2 || !strings.Contains(text, `"type":"notice"`) ||
		!strings.Contains(text, `"reply":"Plain answer."`) ||
		!strings.Contains(text, `"streamFallback":true`) {
		t.Fatalf("stream fallback: calls=%d %s", calls, text)
	}
}

// Structured replies stream only their reply field, never raw JSON;
// the proposal still arrives in the final event.
func TestStreamDisplayFilterStructuredAndProposalFence(t *testing.T) {
	filter := &streamDisplayFilter{structured: true}
	shown := filter.push(`{"reply":"Drafted `) + filter.push(`a test.\nDone","proposals":[{"title":"x"}]}`)
	if shown != "Drafted a test.\nDone" {
		t.Fatalf("structured display %q", shown)
	}
	plain := &streamDisplayFilter{}
	shown = plain.push("Here it is.\n``") + plain.push("`json\n{\"proposals\":[]}\n```")
	if shown != "Here it is." {
		t.Fatalf("proposal fence display %q", shown)
	}
	code := &streamDisplayFilter{}
	shown = code.push("Example:\n```js\nconst x = 1;\n```") + code.flush()
	if shown != "Example:\n```js\nconst x = 1;\n```" {
		t.Fatalf("code fence display %q", shown)
	}
	dsml := &streamDisplayFilter{}
	shown = dsml.push("Reading first.\n<｜DSM") + dsml.push("L｜calls><｜DSML｜invoke name=\"read_file\">") + dsml.flush()
	if shown != "Reading first." {
		t.Fatalf("dsml display %q", shown)
	}
	spaced := &streamDisplayFilter{}
	shown = spaced.push("Reading first.\n< | DSM") + spaced.push("L | calls> < | DSML | invoke name=\"read_file\">") + spaced.flush()
	if shown != "Reading first." {
		t.Fatalf("spaced dsml display %q", shown)
	}
}

// Responses-style streaming: output_text deltas live, completed
// response carries usage into the final badge.
func TestChatStreamingResponsesStyle(t *testing.T) {
	handler, _ := providerTestHandler(t)
	var providerRequest string
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		providerRequest = string(body)
		response.Header().Set("Content-Type", "text/event-stream")
		_, _ = response.Write([]byte(
			"data: {\"type\":\"response.output_text.delta\",\"delta\":\"Respon\"}\n\n" +
				"data: {\"type\":\"response.output_text.delta\",\"delta\":\"ses answer.\"}\n\n" +
				"data: {\"type\":\"response.completed\",\"response\":{\"output_text\":\"Responses answer.\",\"usage\":{\"input_tokens\":10,\"output_tokens\":5,\"total_tokens\":15}}}\n\n"))
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","apiStyle":"responses","baseUrl":"` + fake.URL + `/v1","model":"resp-model","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"resp-model","stream":true,"tools":false,` +
		`"messages":[{"role":"user","content":"hello"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	text := recorder.Body.String()
	if !strings.Contains(providerRequest, `"stream":true`) {
		t.Fatalf("responses stream request: %s", providerRequest)
	}
	for _, want := range []string{
		`"text":"Respon"`, `"reply":"Responses answer."`, `"totalTokens":15`,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("responses stream missing %q: %s", want, text)
		}
	}
}

// Streaming Responses tool loop: reasoning item and split function-call
// argument deltas fold without a completed event, tool events stream
// live, and the replay carries reasoning plus function_call_output.
func TestChatStreamingResponsesToolLoop(t *testing.T) {
	_, handler := readToolFixture(t)
	bodies := []string{}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodies = append(bodies, string(body))
		response.Header().Set("Content-Type", "text/event-stream")
		write := func(line string) {
			_, _ = response.Write([]byte(line + "\n\n"))
			response.(http.Flusher).Flush()
		}
		if len(bodies) == 1 {
			write(`data: {"type":"response.output_item.done","output_index":0,"item":{"type":"reasoning","id":"rs-1","encrypted_content":"enc-stream","summary":[]}}`)
			write(`data: {"type":"response.output_item.added","output_index":1,"item":{"type":"function_call","id":"fc-1","call_id":"call-1","name":"read_block","arguments":""}}`)
			write(`data: {"type":"response.function_call_arguments.delta","output_index":1,"item_id":"fc-1","delta":"{\"name\":\"load"}`)
			write(`data: {"type":"response.function_call_arguments.delta","output_index":1,"item_id":"fc-1","delta":"Feed\",\"file\":\"main.js\"}"}`)
			write(`data: {"type":"response.function_call_arguments.done","output_index":1,"item_id":"fc-1","name":"read_block","arguments":"{\"name\":\"loadFeed\",\"file\":\"main.js\"}"}`)
			return
		}
		write(`data: {"type":"response.output_text.delta","delta":"loadFeed calls fetchPage."}`)
		write(`data: {"type":"response.completed","response":{"output_text":"loadFeed calls fetchPage.","usage":{"input_tokens":200,"output_tokens":20,"total_tokens":220}}}`)
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","apiStyle":"responses","baseUrl":"` + fake.URL + `/v1","model":"resp-stream-tool","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"resp-stream-tool","tier":"standard","task":"chat","project":"demo","stream":true,` +
		`"messages":[{"role":"user","content":"what does loadFeed call?"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	text := recorder.Body.String()
	if recorder.Code != http.StatusOK || len(bodies) != 2 {
		t.Fatalf("responses stream tool chat: %d calls=%d %s", recorder.Code, len(bodies), text)
	}
	if !strings.Contains(bodies[0], `"stream":true`) ||
		!strings.Contains(bodies[0], `"name":"read_block"`) {
		t.Fatalf("first stream request: %s", bodies[0])
	}
	for _, want := range []string{
		`"encrypted_content":"enc-stream"`, `"type":"function_call"`,
		`"type":"function_call_output"`, `"call_id":"call-1"`, "fetchPage",
	} {
		if !strings.Contains(bodies[1], want) {
			t.Fatalf("stream replay missing %q: %s", want, bodies[1])
		}
	}
	for _, want := range []string{
		`"status":"running"`, `"name":"read_block"`, `"status":"completed"`,
		`"text":"loadFeed calls fetchPage."`, `"type":"done"`,
		`"reply":"loadFeed calls fetchPage."`, `"streamed":true`,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("responses stream missing %q: %s", want, text)
		}
	}
}
