import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer } from "node:net";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const installScript = join(repoRoot, "install.sh");
const runScript = join(repoRoot, "run.sh");

// git runs one Git command in a folder and returns trimmed output.
function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

// makeRemote builds a tiny Codecelot-shaped repo with a bare origin.
// It returns { root, origin, seed } so tests can clone and advance it.
function makeRemote() {
  const root = mkdtempSync(join(tmpdir(), "codecelot-install-"));
  const seed = join(root, "seed");
  const origin = join(root, "origin.git");
  mkdirSync(seed);
  execFileSync("git", ["init", "-b", "main", seed]);
  git(seed, "config", "user.email", "test@example.invalid");
  git(seed, "config", "user.name", "Codecelot Test");
  writeFileSync(join(seed, "compose.yaml"), "services:\n  codecelot:\n    image: busybox\n");
  writeFileSync(join(seed, "version.txt"), "one\n");
  git(seed, "add", ".");
  git(seed, "commit", "-m", "one");
  execFileSync("git", ["clone", "--bare", seed, origin]);
  git(seed, "remote", "add", "origin", origin);
  return { root, origin, seed };
}

// advanceRemote adds one commit to origin through the seed checkout.
function advanceRemote(seed) {
  writeFileSync(join(seed, "version.txt"), "two\n");
  git(seed, "add", ".");
  git(seed, "commit", "-m", "two");
  git(seed, "push", "origin", "main");
}

// fakeDocker writes a docker stand-in that logs every call it receives.
function fakeDocker(root) {
  const bin = join(root, "bin");
  const log = join(root, "docker.log");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nexit 0\n`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  return { bin, log };
}

// runInstall runs install.sh with the fake docker first on PATH.
function runInstall(root, bin, args) {
  return spawnSync("sh", [installScript, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CODECELOT_SKIP_HEALTHCHECK: "1",
    },
  });
}

test("install clones, checks Docker, and starts with Compose", () => {
  const { root, origin } = makeRemote();
  const { bin, log } = fakeDocker(root);
  const target = join(root, "installed");
  const result = runInstall(root, bin, ["--dir", target, "--repo", origin]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(target, "version.txt"), "utf8"), "one\n");
  assert.ok(existsSync(join(target, "workspace")));
  const calls = readFileSync(log, "utf8");
  assert.match(calls, /compose version/);
  assert.match(calls, /^info$/m);
  assert.match(calls, /compose .* up --build -d/);
  assert.match(result.stdout, /Codecelot is up to date/);
  assert.match(result.stdout, /http:\/\/localhost:18080/);
});

test("startup update fast-forwards a clean checkout and restarts", () => {
  const { root, origin, seed } = makeRemote();
  const { bin, log } = fakeDocker(root);
  const target = join(root, "installed");
  assert.equal(runInstall(root, bin, ["--dir", target, "--repo", origin]).status, 0);
  advanceRemote(seed);
  const result = runInstall(root, bin, ["--dir", target, "--yes"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(target, "version.txt"), "utf8"), "two\n");
  assert.match(result.stdout, /new Codecelot version is available/);
  assert.match(result.stdout, /Rebuilding and restarting/);
  assert.match(readFileSync(log, "utf8"), /up --build -d/);
});

test("update is skipped without a prompt answer, keeping the old version", () => {
  const { root, origin, seed } = makeRemote();
  const { bin } = fakeDocker(root);
  const target = join(root, "installed");
  assert.equal(runInstall(root, bin, ["--dir", target, "--repo", origin]).status, 0);
  advanceRemote(seed);
  const result = runInstall(root, bin, ["--dir", target]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(target, "version.txt"), "utf8"), "one\n");
  assert.match(result.stderr, /no terminal to prompt on/);
});

test("dirty checkout is never overwritten by an update", () => {
  const { root, origin, seed } = makeRemote();
  const { bin } = fakeDocker(root);
  const target = join(root, "installed");
  assert.equal(runInstall(root, bin, ["--dir", target, "--repo", origin]).status, 0);
  advanceRemote(seed);
  writeFileSync(join(target, "version.txt"), "my local edit\n");
  const result = runInstall(root, bin, ["--dir", target, "--yes"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(target, "version.txt"), "utf8"), "my local edit\n");
  assert.match(result.stderr, /uncommitted changes/);
  assert.match(result.stderr, /will not be overwritten/);
});

test("update-only refuses a dirty checkout and does not restart", () => {
  const { root, origin, seed } = makeRemote();
  const { bin, log } = fakeDocker(root);
  const target = join(root, "installed");
  assert.equal(runInstall(root, bin, ["--dir", target, "--repo", origin]).status, 0);
  advanceRemote(seed);
  writeFileSync(join(target, "version.txt"), "my local edit\n");
  writeFileSync(log, "");
  const result = runInstall(root, bin, ["--dir", target, "--update-only", "--yes"]);
  assert.equal(result.status, 3);
  assert.equal(readFileSync(join(target, "version.txt"), "utf8"), "my local edit\n");
  assert.doesNotMatch(readFileSync(log, "utf8"), /up --build/);
});

test("install refuses a non-empty folder that is not Codecelot", () => {
  const { root, origin } = makeRemote();
  const { bin } = fakeDocker(root);
  const target = join(root, "occupied");
  mkdirSync(target);
  writeFileSync(join(target, "keep.txt"), "keep me\n");
  const result = runInstall(root, bin, ["--dir", target, "--repo", origin]);
  assert.equal(result.status, 1);
  assert.equal(readFileSync(join(target, "keep.txt"), "utf8"), "keep me\n");
  assert.match(result.stderr, /Refusing to overwrite/);
});

test("install script requires Docker instead of bundling it", () => {
  const script = readFileSync(installScript, "utf8");
  assert.match(script, /Docker is not installed/);
  assert.match(script, /docker compose version/);
  assert.match(script, /merge --ff-only/);
  assert.doesNotMatch(script, /git (reset|clean|checkout -f|pull)/);
});

test("default port scans past a busy 18080 and prints the real URL", async () => {
  const { root, origin } = makeRemote();
  const { bin } = fakeDocker(root);
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(18080, "127.0.0.1", resolve));
  try {
    const result = runInstall(root, bin, ["--dir", join(root, "installed"), "--repo", origin]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Port 18080 is used by another program; using free port 18081/);
    assert.match(result.stdout, /Codecelot is running: http:\/\/localhost:18081/);
  } finally {
    blocker.close();
  }
});

test("explicit busy port is refused plainly, not silently swapped", async () => {
  const { root, origin } = makeRemote();
  const { bin } = fakeDocker(root);
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(18099, "127.0.0.1", resolve));
  try {
    const result = runInstall(root, bin,
      ["--dir", join(root, "installed"), "--repo", origin, "--port", "18099"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /port 18099 is already used by another program/);
  } finally {
    blocker.close();
  }
});

test("run.sh starts the agent profile and opens a new browser window", () => {
  const { root, origin } = makeRemote();
  const { bin, log } = fakeDocker(root);
  const browserLog = join(root, "browser.log");
  writeFileSync(join(bin, "fakebrowser"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(browserLog)}\n`);
  chmodSync(join(bin, "fakebrowser"), 0o755);
  const result = spawnSync("sh", [runScript, "--dir", join(root, "installed"), "--repo", origin], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CODECELOT_SKIP_HEALTHCHECK: "1",
      CODECELOT_BROWSER: "fakebrowser",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(log, "utf8"), /--profile agent up --build -d/);
  assert.match(result.stdout, /Codecelot is running: http:\/\/localhost:18080/);
  assert.match(result.stdout, /Opened http:\/\/localhost:18080 in a new fakebrowser window/);
  // The browser opens in the background; give it a moment to log.
  const deadline = Date.now() + 2000;
  while (!existsSync(browserLog) && Date.now() < deadline) {
    execFileSync("sleep", ["0.05"]);
  }
  assert.match(readFileSync(browserLog, "utf8"), /--new-window http:\/\/localhost:18080/);
});

test("run.sh with CODECELOT_NO_OPEN starts without a browser", () => {
  const { root, origin } = makeRemote();
  const { bin } = fakeDocker(root);
  const result = spawnSync("sh", [runScript, "--dir", join(root, "installed"), "--repo", origin], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CODECELOT_SKIP_HEALTHCHECK: "1",
      CODECELOT_NO_OPEN: "1",
      CODECELOT_BROWSER: "fakebrowser-that-does-not-exist",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Codecelot is running: http:\/\/localhost:18080/);
  assert.doesNotMatch(result.stdout, /Opened/);
});
