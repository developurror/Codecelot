import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeTerminalOutput, encodeTerminalInput, parseTerminalStreamChunk,
  terminalSessionLabel, terminalSizeForPixels,
} from "./terminal.ts";

test("input/output base64 round-trips bytes and unicode", () => {
  const text = "echo héllo \x03\x1b[A\n";
  const bytes = decodeTerminalOutput(encodeTerminalInput(text));
  assert.equal(new TextDecoder().decode(bytes), text);
  assert.equal(decodeTerminalOutput("%%%").length, 0);
});

test("pixel size estimate clamps like the sidecar", () => {
  assert.deepEqual(terminalSizeForPixels(800, 360, 8, 15.6), { cols: 100, rows: 23 });
  assert.deepEqual(terminalSizeForPixels(10, 10, 8, 15.6), { cols: 20, rows: 5 });
  assert.deepEqual(terminalSizeForPixels(100000, 100000, 8, 15.6), { cols: 400, rows: 200 });
});

test("stream parser keeps partial lines and skips junk", () => {
  const first = parseTerminalStreamChunk("", '{"type":"output","seq":1,"data":"aGk="}\n{"type":"hea');
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].seq, 1);
  const second = parseTerminalStreamChunk(first.leftover, 'rtbeat"}\nnot json\n{"type":"exit","seq":2,"code":0}\n');
  assert.deepEqual(second.events.map((event) => event.type), ["heartbeat", "exit"]);
  assert.equal(second.leftover, "");
});

test("session labels stay short", () => {
  const base = { shell: "bash", status: "running" };
  assert.equal(terminalSessionLabel(base, 0), "bash 1");
  assert.equal(terminalSessionLabel({ ...base, status: "exited" }, 1), "bash 2 · exited");
});
