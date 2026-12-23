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

import { externalCallerDirection, externalCallerLayoutKey, layoutExternalCallers } from "./externalCallers.ts";

test("layout: incoming above, outgoing below, saved drag wins", () => {
  const caller = (id, kind, entryBlockId, entryBlockName, label) => ({
    id, kind, entryBlockId, entryBlockName, label, callerFile: "src/main.js",
  });
  const callers = [
    caller("a", "route", "b1", "createTodo", "POST /api/todos"),
    caller("b", "event", "b2", "guard", "submit listener"),
    caller("c", "outside", "b3", "orphan", "outside the project"),
  ];
  const positions = { b1: { x: 40, y: 40 }, b2: { x: 380, y: 40 }, b3: { x: 40, y: 340 } };
  const layout = layoutExternalCallers(callers, positions);
  assert.equal(externalCallerDirection(callers[0]), "incoming");
  assert.equal(externalCallerDirection(callers[2]), "outgoing");
  assert.ok(layout.a.y < 40 && layout.b.y < 40, JSON.stringify(layout));
  assert.ok(layout.c.y > 340 + 280, JSON.stringify(layout));
  assert.ok(layout.a.x < layout.b.x, "sorted by entry box");
  const saved = { [externalCallerLayoutKey(callers[0])]: { x: 900, y: 900 } };
  assert.deepEqual(layoutExternalCallers(callers, positions, saved).a,
    { x: 900, y: 900, direction: "incoming" });
  assert.ok(!externalCallerLayoutKey(callers[0]).includes(":" + "1"), "no line numbers in key");
});

import { callerTargetBlock } from "./externalCallers.ts";

test("jump target: named caller, enclosing block, wiring null", () => {
  const blocks = parseBlocks(appJs, "public/app.js");
  const guard = blocks.find((block) => block.name === "guard");
  assert.equal(callerTargetBlock(blocks, { callerName: "guard", callerLine: 1 }).name, "guard");
  assert.equal(callerTargetBlock(blocks, { callerName: "", callerLine: guard.startLine }).name, "guard");
  assert.equal(callerTargetBlock(blocks, { callerName: "", callerLine: blocks.length + 100 }), null);
});

import { endpointTargetForCaller } from "./externalCallers.ts";
test("endpoint jump follows api POST to server handler; layout slots never overlap", () => {
  const files = [
    { path: "public/app.js", text: appJs },
    { path: "src/server.js", text: "export function handleApi(req,res){ if(req.method==='POST' && pathname==='/api/todos'){ sendJson(res,201,{}); } }" },
  ];
  const target = endpointTargetForCaller(
    { incoming: "'/api/todos', { method: 'POST', body: JSON.stringify({ title }) }", callText: "await api('/api/todos', {", callerFile: "public/app.js" },
    files,
  );
  assert.equal(target.file, "src/server.js");
  assert.equal(target.blockName, "handleApi");
  const many = Array.from({length:8},(_,i)=>({id:String(i),kind:"event",entryBlockId:"b1",entryBlockName:"api",label:"submit listener",callerFile:"public/app.js",incoming:`'/api/x${i}'`}));
  const layout = layoutExternalCallers(many, { b1:{x:40,y:400} });
  const spots = Object.values(layout).map(p=>`${p.x},${p.y}`);
  assert.equal(new Set(spots).size, spots.length);
});

test("caller ids unique across same-line methods and across files", () => {
  const dispatch = `
function sendJson(res, status, payload) { res.end(JSON.stringify(payload)); }
export function handleApi(req, res) {
  if (req.method === 'PATCH' || req.method === 'PUT') { sendJson(res, 200, {}); }
}
`;
  const files = [
    { path: "public/app.js", text: appJs },
    { path: "src/server.js", text: dispatch },
  ];
  const serverCallers = findExternalCallers(parseBlocks(dispatch, "src/server.js"), files, "src/server.js");
  const ids = serverCallers.map((caller) => caller.id);
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(", ")}`);
  assert.ok(serverCallers.some((caller) => caller.label === "PATCH"));
  assert.ok(serverCallers.some((caller) => caller.label === "PUT"));
  const appCallers = findExternalCallers(parseBlocks(appJs, "public/app.js"), files, "public/app.js");
  assert.ok(appCallers.every((caller) => caller.id.startsWith("public/app.js::")));
  assert.ok(serverCallers.every((caller) => caller.id.startsWith("src/server.js::")));
  assert.equal(appCallers.filter((caller) => ids.includes(caller.id)).length, 0);
});

test("route circle and endpoint jump land on the handler, not middleware", () => {
  const server = `
function auth(req, res, next) { next(); }
function createTodo(req, res) { return { ok: true }; }
app.post('/api/todos', auth, createTodo);
app.delete('/api/todos/:id', auth, async (req, res) => { res.end(); });
`;
  const files = [
    { path: "public/app.js", text: appJs },
    { path: "src/server.js", text: server },
  ];
  const callers = findExternalCallers(parseBlocks(server, "src/server.js"), files, "src/server.js");
  const route = callers.filter((caller) => caller.kind === "route");
  assert.deepEqual(route.map((caller) => [caller.entryBlockName, caller.label]),
    [["createTodo", "POST /api/todos"]],
    "auth gets no route circle; the inline DELETE handler names no block");
  const target = endpointTargetForCaller(
    { incoming: "'/api/todos', { method: 'POST' }", callText: "await api('/api/todos', {", callerFile: "public/app.js" },
    files,
  );
  assert.equal(target.file, "src/server.js");
  assert.equal(target.blockName, "createTodo");
});
