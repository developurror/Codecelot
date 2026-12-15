// Scaffold demo data for the standalone shell. This mirrors the shape of the
// Todo CRUD example so the layout can be judged, but it is NOT the real
// project model and NOT feature parity with the Muse Space version.

export interface DemoBlock {
  name: string;
  kind: "function" | "data";
  description: string;
  inputs: string[];
  outputs: string[];
  code: string;
  status: string;
  testSummary: string;
  ruleSummary: string;
}

export const demoBlocks: DemoBlock[] = [
  {
    name: "validateTitle",
    kind: "function",
    description: "Clean a todo title and refuse empty or over-long ones.",
    inputs: ["title: string"],
    outputs: ["title: string"],
    code: [
      "function validateTitle(input) {",
      "\tconst title = input.title.trim();",
      "\tif (!title) throw new Error(\"A todo title cannot be empty.\");",
      "\treturn { title };",
      "}",
    ].join("\n"),
    status: '{"title":" Buy milk "} → {"title":"Buy milk"}',
    testSummary: "3 tests · scaffold data",
    ruleSummary: "2 rules · runtime/static checks",
  },
  {
    name: "createTodo",
    kind: "function",
    description: "Append a new todo with a fresh id.",
    inputs: ["title: string", "todos: Todo[]"],
    outputs: ["todos: Todo[]"],
    code: [
      "function createTodo(input) {",
      "\tconst todo = { id: nextId(input.todos), title: input.title, done: false };",
      "\treturn { todos: [...input.todos, todo] };",
      "}",
    ].join("\n"),
    status: "todos: 1 item",
    testSummary: "2 tests · scaffold data",
    ruleSummary: "1 rule · runtime check",
  },
  {
    name: "listTodos",
    kind: "function",
    description: "Report the list with active and done counts.",
    inputs: ["todos: Todo[]"],
    outputs: ["todos: Todo[]", "activeCount: number"],
    code: [
      "function listTodos(input) {",
      "\tconst activeCount = input.todos.filter((todo) => !todo.done).length;",
      "\treturn { todos: input.todos, activeCount };",
      "}",
    ].join("\n"),
    status: "activeCount: 1",
    testSummary: "2 tests · scaffold data",
    ruleSummary: "1 rule · generated cases",
  },
];

export const demoFiles: string[] = [
  "main.js",
  "main.test.js",
  "toast.js",
  "toast.test.js",
];
