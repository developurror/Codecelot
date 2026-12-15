// Todo CRUD example project for Codecelot. Sanitized fixture: small pure
// functions, one per code block, so the graph has something honest to show.

function validateTitle(input) {
	const title = input.title.trim();
	if (!title) {
		throw new Error("A todo title cannot be empty.");
	}
	if (title.length > 120) {
		throw new Error("A todo title cannot be longer than 120 characters.");
	}
	return { title };
}

function nextId(todos) {
	return todos.reduce((highest, todo) => Math.max(highest, todo.id), 0) + 1;
}

function createTodo(input) {
	const todo = { id: nextId(input.todos), title: input.title, done: false };
	return { todos: [...input.todos, todo] };
}

function listTodos(input) {
	const activeCount = input.todos.filter((todo) => !todo.done).length;
	return { todos: input.todos, activeCount };
}

function toggleTodo(input) {
	const todos = input.todos.map((todo) =>
		todo.id === input.id ? { ...todo, done: !todo.done } : todo,
	);
	return { todos };
}

function renameTodo(input) {
	const todos = input.todos.map((todo) =>
		todo.id === input.id ? { ...todo, title: input.title } : todo,
	);
	return { todos };
}

function deleteTodo(input) {
	return { todos: input.todos.filter((todo) => todo.id !== input.id) };
}

export {
	validateTitle,
	createTodo,
	listTodos,
	toggleTodo,
	renameTodo,
	deleteTodo,
};
