# Codecelot

A code editor with a graph view of your code.
Each block of code is a box. Boxes show what goes in and what comes out.
Each box also holds its description, tests, rules, and speed numbers.
AI help is optional. You can write everything by hand.

Runs on your computer, on a real project folder.

## Status

Early. This repo has:

- the screen layout, with demo data (marked "scaffold" on screen)
- a small server that shows the screen and reads/writes one project folder
- a small example project in `examples/todo-crud`

Not here yet: real graph editing, running tests and rules, terminal, Git,
language support, AI connection.

## Run the screen only

```sh
npm install
npm run dev
```

Open the address it prints.

## Run the server

Needs Go installed.

```sh
npm install
npm run build
cd server && go run .
```

Open http://localhost:8080

By default it opens the example project. To open your own folder:

```sh
CODECELOT_PROJECT_ROOT=/path/to/your/project go run .
```

The server can only read and write inside that one folder.

## Run with Docker

```sh
docker compose up --build
```

Open http://localhost:8080

Only the project folder is shared with the container. Nothing else.
To open your own folder:

```sh
CODECELOT_PROJECT=/path/to/your/project docker compose up --build
```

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
