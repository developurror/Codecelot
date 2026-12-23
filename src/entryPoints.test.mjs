import assert from "node:assert/strict";
import test from "node:test";
import { parseBlocks } from "./blocks.ts";
import { domBlockReason, findEntryPoints, reachableBlocks } from "./entryPoints.ts";
import { adaptedRunInput, mockInputForBlock } from "./mocks.ts";
import { createStepRun, runGraph } from "./runner.ts";

const appJs = `
const listEl = document.getElementById('todo-list');
const errorEl = document.getElementById('error');
const formEl = document.getElementById('add-form');
function showError(message) {
  errorEl.textContent = message || '';
  errorEl.hidden = !message;
}
async function api(path, options = {}) {
  const res = await fetch(path, options);
  return res.json();
}
function render(todos) {
  const open = todos.filter((t) => !t.done).length;
  listEl.innerHTML = String(open);
  return open;
}
async function refresh() {
  const data = await api('/api/todos');
  return render(data.todos || []);
}
async function guard(fn) {
  try { showError(''); await fn(); }
  catch (err) { showError(err.message); await refresh(); }
}
async function deleteTodo(id) {
  await guard(async () => { await api('/api/todos/' + id, { method: 'DELETE' }); });
}
formEl.addEventListener('submit', async (event) => {
  event.preventDefault();
  await guard(async () => { await api('/api/todos', { method: 'POST' }); });
});
refresh();
`;

test("entry points come from top-level wiring, several means pick one", () => {
  const blocks = parseBlocks(appJs, "public/app.js");
  const entries = findEntryPoints(blocks, [{ path: "public/app.js", text: appJs }], "public/app.js");
  const names = entries.map((entry) => entry.blockName);
  assert.ok(names.includes("refresh"), names.join(","));
  assert.ok(names.includes("guard"), names.join(","));
  assert.ok(!names.includes("showError"), "internal helper is not a starting point");
  assert.ok(!names.includes("render"));
  assert.ok(entries.length > 1, "several starting points: user picks");
});

test("route handlers are entry points labelled by method and route", () => {
  const server = `
export function createTodo(req, res) { return { ok: true }; }
export function listTodos(req, res) { return { todos: [] }; }
function helper() { return 1; }
`;
  const main = `
import { createTodo, listTodos } from "./server.js";
app.get('/api/todos', listTodos);
app.post('/api/todos', createTodo);
`;
  const blocks = parseBlocks(server, "src/server.js");
  const entries = findEntryPoints(blocks, [
    { path: "src/server.js", text: server },
    { path: "src/main.js", text: main },
  ], "src/server.js");
  assert.deepEqual(
    entries.map((entry) => `${entry.blockName} ${entry.label}`).sort(),
    ["createTodo POST /api/todos", "listTodos GET /api/todos"],
  );
});

test("route middleware is not the handler: last argument wins", () => {
  const server = `
function auth(req, res, next) { next(); }
function validate(req, res, next) { next(); }
function createTodo(req, res) { return { ok: true }; }
function listTodos(req, res) { return { todos: [] }; }
app.post('/api/todos', auth, createTodo);
app.get('/api/todos', [auth, validate], listTodos);
app.put('/api/todos/:id', auth(), ctrl.createTodo);
app.delete('/api/todos/:id', auth, async (req, res) => { res.end(); });
app.use('/api', auth);
`;
  const blocks = parseBlocks(server, "src/server.js");
  const entries = findEntryPoints(blocks, [{ path: "src/server.js", text: server }], "src/server.js");
  const byName = Object.fromEntries(entries.map((entry) => [entry.blockName, entry.label]));
  assert.equal(byName.createTodo, "POST /api/todos, PUT /api/todos/:id");
  assert.equal(byName.listTodos, "GET /api/todos");
  // auth is middleware on those routes; only app.use names it last.
  assert.equal(byName.auth, "USE /api");
  assert.ok(!entries.some((entry) => entry.label.includes("DELETE")),
    "inline arrow handler names no block");
});

test("reachable blocks follow calls and data reads from the entry", () => {
  const blocks = parseBlocks(appJs, "public/app.js");
  const refresh = blocks.find((block) => block.name === "refresh");
  const names = reachableBlocks(refresh, blocks).map((block) => block.name);
  assert.ok(names.includes("api") && names.includes("render"));
  assert.ok(names.includes("listEl"), "render reads listEl");
  assert.ok(!names.includes("deleteTodo"), "unrelated block stays out");
});

test("DOM blocks are not probed, never failed on a null element", async () => {
  const blocks = parseBlocks(appJs, "public/app.js");
  const showError = blocks.find((block) => block.name === "showError");
  assert.match(domBlockReason(showError, blocks), /DOM element errorEl/);
  const files = [{ path: "public/app.js", text: appJs }];
  const input = adaptedRunInput(blocks, {}, {}, appJs).input;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => ({ todos: [] }) });
  let results;
  try {
    results = await runGraph(files, "public/app.js", blocks, input, () => {});
  } finally { globalThis.fetch = realFetch; }
  for (const result of results) {
    assert.equal(result.ok, true, `${result.blockName}: ${result.error}`);
    assert.doesNotMatch(result.error, /textContent.*null|null.*textContent/);
  }
  const skipped = results.filter((result) => result.skipped).map((result) => result.blockName);
  assert.ok(skipped.includes("showError") && skipped.includes("render"), skipped.join(","));
});

test("mock input is built per parameter type and structure", () => {
  const source = `
function showError(message) { return message.trim(); }
function render(todos) { return todos.filter((t) => !t.done).map((t) => t.title); }
function save(todo) { return todo.title + String(todo.done); }
function clamp(value: number, label: string) { return label + value; }
`;
  const blocks = parseBlocks(source, "app.ts");
  const byName = (name) => blocks.find((block) => block.name === name);
  assert.equal(mockInputForBlock(byName("showError")).message, "mock-message");
  const todos = mockInputForBlock(byName("render")).todos;
  assert.ok(Array.isArray(todos) && todos[0].done === false && "title" in todos[0]);
  const todo = mockInputForBlock(byName("save")).todo;
  assert.equal(todo.done, false);
  assert.ok("title" in todo);
  assert.deepEqual(mockInputForBlock(byName("clamp"), source), { value: 1, label: "mock-label" });
});

test("step run skips DOM blocks with the reason", async () => {
  const blocks = parseBlocks(appJs, "public/app.js");
  const files = [{ path: "public/app.js", text: appJs }];
  const input = adaptedRunInput(blocks, {}, {}, appJs).input;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => ({ todos: [] }) });
  const stepRun = createStepRun(files, "public/app.js", blocks, input, () => {});
  let result = await stepRun.next();
  const seen = [];
  while (result) {
    seen.push(result);
    result = await stepRun.next();
  }
  globalThis.fetch = realFetch;
  assert.ok(seen.every((entry) => entry.ok), seen.map((entry) => entry.error).join("; "));
  assert.ok(seen.some((entry) => entry.skipped));
});
