// Unit tests for main.js, in Codecelot's test(...) shape: block name,
// plain-language description, input, expected output. The standalone runner
// does not execute these yet; they are the contract fixture.

test("validateTitle", "Surrounding spaces are trimmed", {
	input: { title: "  Buy milk  " },
	expected: { title: "Buy milk" },
});

test("validateTitle", "A normal title passes through unchanged", {
	input: { title: "Write the spec" },
	expected: { title: "Write the spec" },
});

test("createTodo", "Appends a new open todo", {
	input: { title: "Buy milk", todos: [] },
	expected: { todos: [{ id: 1, title: "Buy milk", done: false }] },
});

test("listTodos", "Counts only open todos as active", {
	input: {
		todos: [
			{ id: 1, title: "Buy milk", done: false },
			{ id: 2, title: "Write the spec", done: true },
		],
	},
	expected: {
		todos: [
			{ id: 1, title: "Buy milk", done: false },
			{ id: 2, title: "Write the spec", done: true },
		],
		activeCount: 1,
	},
});

test("toggleTodo", "Flips done on the matching todo only", {
	input: { id: 1, todos: [{ id: 1, title: "Buy milk", done: false }] },
	expected: { todos: [{ id: 1, title: "Buy milk", done: true }] },
});

test("deleteTodo", "Removes the matching todo", {
	input: { id: 1, todos: [{ id: 1, title: "Buy milk", done: false }] },
	expected: { todos: [] },
});
