# How Codecelot is put together

## One tool, two homes

Codecelot shows code two ways at once: as text, and as a graph of boxes.
Each box is one block of code. The text and the graph must always agree.
That agreement is the point: you can follow the logic even when a block's
code is hard to read.

The two versions share the same basic shapes: what a box is, what a file
is, what a test and a rule look like, what a run result holds. Only the
part underneath differs: where files are kept, and how the AI is reached.
That keeps one tool instead of two tools drifting apart.

## The screen: same approach in both versions

The screen is React and TypeScript, same as the Space version.
The first plan was Vue. Rewriting now would mean keeping two editors
alive while the tool is still taking shape. So: same screen approach,
different underneath. A Vue rewrite can come later, only if needed.

The screen talks to a small set of addresses: `/api/health`, `/api/files`,
`/api/file`. In the Space version, the same screens talk to Space storage
instead.

## Space version

Runs inside Muse. Chat, AI drafts, and fix proposals live in the editor.
Its disk copy does not last, so real project folders do not live there.
It stays maintained; it is good for small projects and quick tries.

## Standalone version: a small Go server

One Go program, no outside packages. It shows the built screen and gives
it access to one real project folder: list files, read a file, write a
file. Later it grows Git, a terminal, language support, and AI connection.

Go because the job is handling files, programs, and connections, and one
Go program runs the same on Linux, macOS, and Windows with nothing to
install first.

Settings, all optional:

- `CODECELOT_PROJECT_ROOT` — the one folder it may touch
- `CODECELOT_ADDR` — where it listens (default `:8080`)
- `CODECELOT_WEB_ROOT` — where the built screen is

## Folder safety

The server may only read and write inside the opened project folder.
A path like `../secret`, a full path like `/etc/passwd`, or a link that
points outside must be refused.

Every file request goes through one check, `resolveProjectPath` in
`server/main.go`. Its tests are in `server/main_test.go`: going up a
folder, full paths, nested files, and a link escaping the project.

One small tested check is the first wall. System file permissions are
the second.

## Docker: only the project folder goes in

`Dockerfile` builds the screen and the server into one image.
`compose.yaml` shares exactly one folder with it: the project, at
`/project`. Nothing else from your computer is visible inside.

Even if the server had a safety bug, the rest of the disk is not there
to reach.

## Bringing the Space code here

The Space version's code is not in this repo yet. There is no direct way
to export it from here, and this doc will not pretend otherwise. The
plan, in order:

1. Copy the Space code in, marked with the version it came from, after a
   check for secrets and personal data.
2. Write down the shared shapes (box, file, test, rule, run) as types
   both versions use.
3. Move screens over one at a time, checking against the Todo example.
4. Add export/import so a project can travel between the two versions.

Until step 1, this repo is the standalone start plus the written plan,
and the Space version is the living reference.
