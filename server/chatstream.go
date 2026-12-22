package main

// Chat streaming: the provider answers over SSE, Codecelot forwards
// plain NDJSON events to the browser as they arrive (delta, tool,
// attempt, done, error). The final done event carries the same result
// object the non-streaming reply always had, so badge, proposals,
// fallback, quotas, and the tool loop keep one shape.

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

// chatEventSink receives one stream event. Nil means no streaming.
type chatEventSink func(event map[string]any)

// ndjsonChatSink writes events to the browser, flushing each one so
// tokens and tool calls show live instead of at the end of the turn.
func ndjsonChatSink(response http.ResponseWriter) chatEventSink {
	response.Header().Set("Content-Type", "application/x-ndjson")
	response.Header().Set("Cache-Control", "no-cache")
	response.Header().Set("X-Accel-Buffering", "no")
	response.WriteHeader(http.StatusOK)
	flusher, _ := response.(http.Flusher)
	var mutex sync.Mutex
	return func(event map[string]any) {
		data, err := json.Marshal(event)
		if err != nil {
			return
		}
		mutex.Lock()
		defer mutex.Unlock()
		_, _ = response.Write(append(data, '\n'))
		if flusher != nil {
			flusher.Flush()
		}
	}
}

// streamDisplayFilter turns raw model text into text worth showing
// live. A structured reply streams as JSON, so only its reply field
// shows; a proposal fence at the end is held back because the final
// event turns it into a proposal card. Everything else passes
// through token by token.
type streamDisplayFilter struct {
	structured bool
	raw        string
	shown      string
}

func (filter *streamDisplayFilter) push(delta string) string {
	if delta == "" {
		return ""
	}
	filter.raw += delta
	display := filter.displayable()
	if !strings.HasPrefix(display, filter.shown) {
		// Display only ever grows; if it somehow rewrote itself,
		// show nothing more and let the final event correct it.
		return ""
	}
	next := display[len(filter.shown):]
	filter.shown = display
	return next
}

// flush releases text held back only because it might have become a
// proposal fence. Called when the provider call ends cleanly.
func (filter *streamDisplayFilter) flush() string {
	if filter.structured {
		return ""
	}
	display := filter.raw
	// Full marker only here: a trailing partial marker at flush
	// time is ordinary text and gets released.
	if index := dsmlMarkerPattern.FindStringIndex(display); index != nil {
		display = display[:index[0]]
	}
	if index := proposalFenceIndex(display); index >= 0 {
		display = display[:index]
	}
	display = strings.TrimRight(display, " \t\r\n")
	if !strings.HasPrefix(display, filter.shown) {
		return ""
	}
	next := display[len(filter.shown):]
	filter.shown = display
	return next
}

func (filter *streamDisplayFilter) displayable() string {
	if filter.structured {
		text := structuredReplyPrefix(filter.raw)
		if index := dsmlTextIndex(text); index >= 0 {
			return strings.TrimRight(text[:index], " \t\r\n")
		}
		return text
	}
	text := filter.raw
	// Leaked DSML tool markup is never chat text; cut it live,
	// including a trailing partial marker still arriving.
	if index := dsmlTextIndex(text); index >= 0 {
		return strings.TrimRight(text[:index], " \t\r\n")
	}
	if index := proposalFenceIndex(text); index >= 0 {
		return strings.TrimRight(text[:index], " \t\r\n")
	}
	// Hold back a trailing partial fence marker ("``", "```j", ...)
	// until the next chunk proves it is ordinary code or a proposal.
	for _, marker := range []string{"\n```json", "```json", "\n```", "```"} {
		for length := len(marker) - 1; length > 0; length-- {
			if strings.HasSuffix(text, marker[:length]) {
				return text[:len(text)-length]
			}
		}
	}
	return text
}

// proposalFenceIndex finds a fenced json block whose body starts like
// a proposal payload. Ordinary json examples also match; they are
// held back live and restored by the final reply text.
func proposalFenceIndex(text string) int {
	search := 0
	for {
		index := strings.Index(text[search:], "```json")
		if index < 0 {
			return -1
		}
		index += search
		rest := strings.TrimSpace(text[index+len("```json"):])
		if rest == "" || strings.HasPrefix(rest, "{") || strings.HasPrefix(rest, "[") {
			return index
		}
		search = index + len("```json")
	}
}

// structuredReplyPrefix decodes as much of the {"reply": "..."} string
// as has arrived, stopping cleanly inside an unfinished escape.
func structuredReplyPrefix(raw string) string {
	key := strings.Index(raw, `"reply"`)
	if key < 0 {
		return ""
	}
	rest := raw[key+len(`"reply"`):]
	colon := strings.Index(rest, ":")
	if colon < 0 {
		return ""
	}
	rest = strings.TrimLeft(rest[colon+1:], " \t\r\n")
	if !strings.HasPrefix(rest, `"`) {
		return ""
	}
	rest = rest[1:]
	var out strings.Builder
	for index := 0; index < len(rest); index++ {
		char := rest[index]
		if char == '"' {
			break
		}
		if char != '\\' {
			out.WriteByte(char)
			continue
		}
		if index+1 >= len(rest) {
			break
		}
		index++
		switch rest[index] {
		case 'n':
			out.WriteByte('\n')
		case 't':
			out.WriteByte('\t')
		case 'r':
			out.WriteByte('\r')
		case 'b':
			out.WriteByte('\b')
		case 'f':
			out.WriteByte('\f')
		case 'u':
			if index+4 >= len(rest) {
				return out.String()
			}
			code, err := strconv.ParseUint(rest[index+1:index+5], 16, 32)
			if err != nil {
				return out.String()
			}
			index += 4
			runeValue := rune(code)
			// Join a surrogate pair when the second half has arrived.
			if utf16.IsSurrogate(runeValue) && index+6 < len(rest) && rest[index+1] == '\\' && rest[index+2] == 'u' {
				if low, err := strconv.ParseUint(rest[index+3:index+7], 16, 32); err == nil {
					if joined := utf16.DecodeRune(runeValue, rune(low)); joined != '\uFFFD' {
						runeValue = joined
						index += 6
					}
				}
			}
			out.WriteRune(runeValue)
		default:
			out.WriteByte(rest[index])
		}
	}
	return out.String()
}

// providerStreamResult is one streamed provider call folded back into
// the same shape a plain call returns, plus the text seen so far.
type providerStreamResult struct {
	status  int
	data    []byte
	headers http.Header
	text    string
	err     error
}

// callProviderStreaming asks the provider to stream and forwards text
// deltas as they land. Tool-call deltas are merged by index, keeping
// provider extras such as Gemini's thought_signature, and the folded
// result matches the non-streaming reply shape exactly.
func callProviderStreaming(ctx context.Context, provider storedProvider, path string, payload map[string]any, onDelta func(string)) providerStreamResult {
	request, base, err := providerRequest(ctx, provider, http.MethodPost, path, payload)
	if err != nil {
		return providerStreamResult{err: err}
	}
	request.Header.Set("Accept", "text/event-stream")
	response, err := providerHTTPClientTimeout(provider.Local, 10*time.Minute).Do(request)
	if err != nil {
		return providerStreamResult{err: fmt.Errorf("could not reach %s", base.Host)}
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		data, _ := io.ReadAll(io.LimitReader(response.Body, maxProviderBodyBytes))
		return providerStreamResult{status: response.StatusCode, data: data, headers: response.Header}
	}
	contentType := strings.ToLower(response.Header.Get("Content-Type"))
	if !strings.Contains(contentType, "text/event-stream") {
		// The provider ignored streaming and sent one JSON reply.
		data, readErr := io.ReadAll(io.LimitReader(response.Body, maxProviderBodyBytes))
		if readErr != nil {
			return providerStreamResult{status: response.StatusCode, headers: response.Header, err: readErr}
		}
		text, _ := providerReplyText(provider, data)
		if text != "" && onDelta != nil {
			onDelta(text)
		}
		return providerStreamResult{status: response.StatusCode, data: data, headers: response.Header, text: text}
	}
	if effectiveAPIStyle(provider) == "responses" {
		return readResponsesStream(response, onDelta)
	}
	return readChatStream(response, onDelta)
}

// sseDataLines yields each SSE data payload. Lines can be long (tool
// arguments), so the buffer is sized well past bufio's default.
func sseDataLines(body io.Reader, handle func(string) error) error {
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 0, 64*1024), maxProviderBodyBytes)
	var dataLines []string
	flush := func() error {
		if len(dataLines) == 0 {
			return nil
		}
		payload := strings.Join(dataLines, "\n")
		dataLines = nil
		return handle(payload)
	}
	for scanner.Scan() {
		line := strings.TrimRight(scanner.Text(), "\r")
		if line == "" {
			if err := flush(); err != nil {
				return err
			}
			continue
		}
		if strings.HasPrefix(line, "data:") {
			dataLines = append(dataLines, strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return flush()
}

// readChatStream folds chat-completions chunks into one reply object.
func readChatStream(response *http.Response, onDelta func(string)) providerStreamResult {
	var text strings.Builder
	toolCalls := map[int]map[string]any{}
	var usage json.RawMessage
	finishReason := ""
	streamErr := sseDataLines(response.Body, func(payload string) error {
		if payload == "[DONE]" {
			return nil
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content   json.RawMessage  `json:"content"`
					ToolCalls []map[string]any `json:"tool_calls"`
				} `json:"delta"`
				FinishReason string `json:"finish_reason"`
			} `json:"choices"`
			Usage json.RawMessage `json:"usage"`
			Error json.RawMessage `json:"error"`
		}
		if json.Unmarshal([]byte(payload), &chunk) != nil {
			return nil
		}
		if len(chunk.Error) > 0 && string(chunk.Error) != "null" {
			return fmt.Errorf("provider stream error: %s", providerErrorDetail([]byte(`{"error":`+string(chunk.Error)+`}`)))
		}
		if len(chunk.Usage) > 0 && string(chunk.Usage) != "null" {
			usage = chunk.Usage
		}
		for _, choice := range chunk.Choices {
			if choice.FinishReason != "" {
				finishReason = choice.FinishReason
			}
			if delta := deltaText(choice.Delta.Content); delta != "" {
				if text.Len()+len(delta) > maxProviderBodyBytes {
					return fmt.Errorf("provider reply too large")
				}
				text.WriteString(delta)
				if onDelta != nil {
					onDelta(delta)
				}
			}
			for _, call := range choice.Delta.ToolCalls {
				mergeToolCallDelta(toolCalls, call)
			}
		}
		return nil
	})
	message := map[string]any{"role": "assistant", "content": text.String()}
	if len(toolCalls) > 0 {
		indexes := make([]int, 0, len(toolCalls))
		for index := range toolCalls {
			indexes = append(indexes, index)
		}
		sort.Ints(indexes)
		calls := []map[string]any{}
		for _, index := range indexes {
			calls = append(calls, toolCalls[index])
		}
		message["tool_calls"] = calls
	}
	folded := map[string]any{
		"choices": []map[string]any{{"message": message, "finish_reason": finishReason}},
	}
	if usage != nil {
		folded["usage"] = usage
	}
	data, _ := json.Marshal(folded)
	return providerStreamResult{
		status: response.StatusCode, data: data, headers: response.Header,
		text: text.String(), err: streamErr,
	}
}

// deltaText reads a delta content field: a string, or text parts.
func deltaText(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return text
	}
	var parts []struct {
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &parts) == nil {
		joined := ""
		for _, part := range parts {
			joined += part.Text
		}
		return joined
	}
	return ""
}

// mergeToolCallDelta folds one streamed tool-call fragment into the
// call at its index. Arguments arrive in pieces and concatenate;
// identity fields and provider extras (thought_signature) overwrite.
func mergeToolCallDelta(toolCalls map[int]map[string]any, delta map[string]any) {
	index := len(toolCalls)
	if raw, ok := delta["index"].(float64); ok {
		index = int(raw)
	}
	call, exists := toolCalls[index]
	if !exists {
		call = map[string]any{}
		toolCalls[index] = call
	}
	for key, value := range delta {
		if key == "index" || key == "function" {
			continue
		}
		if value != nil && value != "" {
			call[key] = value
		}
	}
	deltaFunction, _ := delta["function"].(map[string]any)
	if deltaFunction == nil {
		return
	}
	function, _ := call["function"].(map[string]any)
	if function == nil {
		function = map[string]any{}
		call["function"] = function
	}
	for key, value := range deltaFunction {
		if key == "arguments" {
			previous, _ := function["arguments"].(string)
			next, _ := value.(string)
			if len(previous)+len(next) <= maxProviderBodyBytes {
				function["arguments"] = previous + next
			}
			continue
		}
		if value != nil && value != "" {
			function[key] = value
		}
	}
	if _, ok := call["type"]; !ok {
		call["type"] = "function"
	}
}

// readResponsesStream folds Responses API events. The completed event
// carries the whole response object, usage included. Output items and
// function-call argument deltas are also collected, so a provider
// that ends the stream without a completed event still folds into a
// reply whose reasoning and function_call items replay verbatim.
func readResponsesStream(response *http.Response, onDelta func(string)) providerStreamResult {
	var text strings.Builder
	var completed []byte
	items := map[int]map[string]any{}
	itemAt := func(index int) map[string]any {
		item, exists := items[index]
		if !exists {
			item = map[string]any{}
			items[index] = item
		}
		return item
	}
	streamErr := sseDataLines(response.Body, func(payload string) error {
		if payload == "[DONE]" {
			return nil
		}
		var event struct {
			Type        string          `json:"type"`
			Delta       string          `json:"delta"`
			Text        string          `json:"text"`
			Arguments   string          `json:"arguments"`
			Name        string          `json:"name"`
			ItemID      string          `json:"item_id"`
			OutputIndex *int            `json:"output_index"`
			Item        map[string]any  `json:"item"`
			Response    json.RawMessage `json:"response"`
			Error       json.RawMessage `json:"error"`
			Message     string          `json:"message"`
		}
		if json.Unmarshal([]byte(payload), &event) != nil {
			return nil
		}
		switch event.Type {
		case "response.output_text.delta":
			if text.Len()+len(event.Delta) > maxProviderBodyBytes {
				return fmt.Errorf("provider reply too large")
			}
			text.WriteString(event.Delta)
			if onDelta != nil && event.Delta != "" {
				onDelta(event.Delta)
			}
		case "response.output_text.done":
			if text.Len() == 0 && event.Text != "" {
				text.WriteString(event.Text)
				if onDelta != nil {
					onDelta(event.Text)
				}
			}
		case "response.output_item.added", "response.output_item.done":
			if event.Item != nil {
				index := len(items)
				if event.OutputIndex != nil {
					index = *event.OutputIndex
				}
				if event.Type == "response.output_item.done" {
					items[index] = event.Item
				} else if _, exists := items[index]; !exists {
					items[index] = event.Item
				}
			}
		case "response.function_call_arguments.delta",
			"response.function_call_arguments.done":
			index := len(items)
			if event.OutputIndex != nil {
				index = *event.OutputIndex
			}
			item := itemAt(index)
			if _, ok := item["type"]; !ok {
				item["type"] = "function_call"
			}
			if event.ItemID != "" {
				if _, ok := item["id"]; !ok {
					item["id"] = event.ItemID
				}
			}
			if event.Name != "" {
				item["name"] = event.Name
			}
			if event.Type == "response.function_call_arguments.done" {
				if event.Arguments != "" {
					item["arguments"] = event.Arguments
				}
			} else {
				previous, _ := item["arguments"].(string)
				if len(previous)+len(event.Delta) > maxProviderBodyBytes {
					return fmt.Errorf("provider reply too large")
				}
				item["arguments"] = previous + event.Delta
			}
		case "response.completed", "response.incomplete":
			if len(event.Response) > 0 {
				completed = event.Response
			}
		case "response.failed", "error":
			detail := event.Message
			if detail == "" && len(event.Response) > 0 {
				detail = providerErrorDetail(event.Response)
			}
			if detail == "" && len(event.Error) > 0 {
				detail = providerErrorDetail([]byte(`{"error":` + string(event.Error) + `}`))
			}
			if detail == "" {
				detail = "provider stream failed"
			}
			return fmt.Errorf("%s", detail)
		}
		return nil
	})
	data := completed
	if len(items) > 0 {
		indexes := make([]int, 0, len(items))
		for index := range items {
			indexes = append(indexes, index)
		}
		sort.Ints(indexes)
		output := []map[string]any{}
		for _, index := range indexes {
			output = append(output, items[index])
		}
		if data == nil {
			data, _ = json.Marshal(map[string]any{
				"output_text": text.String(), "output": output,
			})
		} else {
			// A completed event without output items still needs the
			// collected ones, or tool calls in it would be lost.
			var folded map[string]any
			if json.Unmarshal(data, &folded) == nil {
				if existing, _ := folded["output"].([]any); len(existing) == 0 {
					folded["output"] = output
					data, _ = json.Marshal(folded)
				}
			}
		}
	}
	if data == nil {
		data, _ = json.Marshal(map[string]any{"output_text": text.String()})
	}
	status := response.StatusCode
	if streamErr != nil && completed == nil && text.Len() == 0 {
		// Nothing arrived before the failure: report it like a plain
		// provider error so capacity fallback still applies.
		status = http.StatusBadGateway
		data, _ = json.Marshal(map[string]any{"error": map[string]any{"message": streamErr.Error()}})
		return providerStreamResult{status: status, data: data, headers: response.Header}
	}
	return providerStreamResult{
		status: status, data: data, headers: response.Header,
		text: text.String(), err: streamErr,
	}
}

// streamRejected reports a provider refusing the stream request
// itself, the one case the turn retries without streaming.
func streamRejected(status int, data []byte) bool {
	if status != http.StatusBadRequest && status != http.StatusUnprocessableEntity &&
		status != http.StatusNotImplemented {
		return false
	}
	text := strings.ToLower(string(data))
	return strings.Contains(text, "stream") &&
		(strings.Contains(text, "not support") || strings.Contains(text, "unsupported") ||
			strings.Contains(text, "unknown") || strings.Contains(text, "invalid") ||
			strings.Contains(text, "stream_options"))
}

// chatStreamWriter is the sink plus whether anything was sent, so
// error paths know the NDJSON header is already on the wire.
type chatStreamWriter struct {
	sink    chatEventSink
	started bool
}

func (writer *chatStreamWriter) emit(event map[string]any) {
	if writer == nil || writer.sink == nil {
		return
	}
	writer.started = true
	writer.sink(event)
}

// fail sends one error in whichever shape the turn is using.
func (writer *chatStreamWriter) fail(response http.ResponseWriter, status int, payload map[string]any) {
	if writer != nil && writer.sink != nil {
		event := map[string]any{"type": "error", "status": status}
		for key, value := range payload {
			event[key] = value
		}
		writer.emit(event)
		return
	}
	writeJSON(response, status, payload)
}

// done sends the final result in whichever shape the turn is using.
func (writer *chatStreamWriter) done(response http.ResponseWriter, payload map[string]any) {
	if writer != nil && writer.sink != nil {
		writer.emit(map[string]any{"type": "done", "result": payload})
		return
	}
	writeJSON(response, http.StatusOK, payload)
}

// streamUnsupported remembers providers that rejected streaming, so
// later turns go straight to a plain call instead of paying a failed
// request each time. The reply still arrives; it just is not live.
var streamUnsupported = struct {
	sync.Mutex
	keys map[string]bool
}{keys: map[string]bool{}}

func streamKnownUnsupported(provider storedProvider) bool {
	streamUnsupported.Lock()
	defer streamUnsupported.Unlock()
	return streamUnsupported.keys[structuredMemoryKey(provider)]
}

func rememberStreamUnsupported(provider storedProvider) {
	streamUnsupported.Lock()
	defer streamUnsupported.Unlock()
	streamUnsupported.keys[structuredMemoryKey(provider)] = true
}
