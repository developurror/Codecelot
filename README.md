# Codecelot

A code editor with a graph view of your code.
Each block of code is a box. Boxes show what goes in and what comes out.
Each box also holds its description, tests, rules, and speed numbers.
AI help is optional. You can write everything by hand.

Runs on your computer. Your projects live in one workspace folder.

## Status

Early. This repo has:

- a workspace folder holding your projects, one folder per project
- a project picker and file tree; the tree root is the project folder
- a plain editor that opens and saves real files (Ctrl+S)
- a small server, and a Docker setup that shares only the workspace folder
- a small example project in `examples/todo-crud`

Not here yet: the box graph, running tests and rules, terminal, Git,
language support, AI connection.

## Run with Docker

```sh
docker compose up --build
```

Open http://localhost:8080

If port 8080 is already used by another program, pick another port:

```sh
CODECELOT_PORT=18080 docker compose up --build
```

Then open http://localhost:18080

Projects live in `./workspace`. Only that folder is shared with the
container. Nothing else on your computer is visible inside it.
Creating or editing a file in Codecelot changes the same file in that
folder.

Use your own workspace folder:

```sh
CODECELOT_WORKSPACE=/path/to/your/workspace docker compose up --build
```

Files made in the container belong to user 1000 by default. If that is
not you, set your ids first. Run `id -u` and `id -g` to find them:

```sh
CODECELOT_UID=$(id -u) CODECELOT_GID=$(id -g) docker compose up --build
```

Try the example: copy `examples/todo-crud` into your workspace folder,
then pick it in the project picker.

## Run without Docker

Needs Go installed.

```sh
npm install
npm run build
cd server && go run .
```

Open http://localhost:8080

By default it uses the `workspace` folder in this repo. To use your own:

```sh
CODECELOT_WORKSPACE_ROOT=/path/to/your/workspace go run .
```

## Run the screen only

```sh
npm install
npm run dev
```

Open the address it prints. Without the server it cannot open projects;
it says so on screen.

## Check your work

```sh
npm run build              # check and build the screen
cd server && go test ./... # check the folder safety rules
```

## More detail

See [docs/architecture.md](docs/architecture.md).

## License

Copyright (C) 2026 the developurror.

AGPL version 3 or later, copyleft. If you host a changed version, you must
share your source code too. See [LICENSE](LICENSE).
