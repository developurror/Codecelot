import assert from "node:assert/strict";
import test from "node:test";
import { parseBlocks } from "./blocks.ts";
import { externalCallerState, findExternalCallers } from "./externalCallers.ts";

const appJs = `
const formEl = document.getElementById('add-form');
async function api(path, options = {}) { const res = await fetch(path, options); return res.json(); }
async function refresh() { const data = await api('/api/todos'); return data; }
async function guard(fn) { try { await fn(); } catch (err) { await refresh(); } }
formEl.addEventListener('submit', async (event) => { await guard(async () => {}); });
refresh();
`;
const serverJs = `
export function createTodo(req, res) { return { ok: true }; }
export function listTodos(req, res) { return { todos: [] }; }
export function orphan(value) { return value * 2; }
`;
const mainJs = `
import { createTodo, listTodos } from './server.js';
app.post('/api/todos', createTodo);
app.get('/api/todos', listTodos);
export function boot() { const started = refresh(); return started; }
`;

test("external callers: route, other file, event, top-level, outside", () => {
  const files = [
    { path: "public/app.js", text: appJs },
    { path: "src/server.js", text: serverJs },
    { path: "src/main.js", text: mainJs },
  ];
  const appCallers = findExternalCallers(parseBlocks(appJs, "public/app.js"), files, "public/app.js");
  const refresh = appCallers.filter((caller) => caller.entryBlockName === "refresh");
  assert.ok(refresh.some((caller) => caller.kind === "top-level"), JSON.stringify(refresh));
  assert.ok(refresh.some((caller) => caller.kind === "file" && caller.callerName === "boot"
    && caller.outgoing.includes("started")), JSON.stringify(refresh));
  const guard = appCallers.filter((caller) => caller.entryBlockName === "guard");
  assert.ok(guard.some((caller) => caller.kind === "event" && caller.label.includes("submit")),
    JSON.stringify(guard));
  // Internal callers are wires, not circles: api is only called inside.
  assert.ok(!appCallers.some((caller) => caller.entryBlockName === "api"));

  const serverCallers = findExternalCallers(parseBlocks(serverJs, "src/server.js"), files, "src/server.js");
  const create = serverCallers.find((caller) => caller.entryBlockName === "createTodo");
  assert.equal(create.kind, "route");
  assert.equal(create.label, "POST /api/todos");
  assert.equal(create.callerFile, "src/main.js");
  assert.ok(create.incoming.includes("POST /api/todos"));
  const orphan = serverCallers.find((caller) => caller.entryBlockName === "orphan");
  assert.equal(orphan.kind, "outside");
});

test("circle state follows its entry block live/run result", () => {
  const caller = { entryBlockId: "x" };
  assert.equal(externalCallerState(caller, undefined, undefined), "idle");
  assert.equal(externalCallerState(caller, { ok: true }, undefined), "live");
  assert.equal(externalCallerState(caller, { ok: false }, { ok: true }), "error");
  assert.equal(externalCallerState(caller, undefined, { ok: true }), "ran");
  assert.equal(externalCallerState(caller, undefined, { ok: false }), "error");
});
