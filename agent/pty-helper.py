#!/usr/bin/env python3
"""Own one shell on a real pseudo-terminal (PTY).

The sidecar talks to this helper over pipes with one JSON object per
line. Commands in:  {"type":"input","data":"<base64>"}
                    {"type":"resize","cols":100,"rows":30}
                    {"type":"stop"}
Events out:         {"type":"output","data":"<base64>"}
                    {"type":"exit","code":0,"signal":null}

The shell gets the PTY slave as stdin/stdout/stderr and as its
controlling terminal, so job control, Ctrl-C, colours, prompts, and
full-screen programs behave like a desktop terminal. This helper runs
only inside the agent container; the shell inherits the scrubbed
environment and project folder the sidecar chose.
"""

import base64
import fcntl
import json
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios
import time


def emit(event):
    sys.stdout.write(json.dumps(event) + "\n")
    sys.stdout.flush()


def set_winsize(fd, cols, rows):
    cols = max(20, min(400, int(cols)))
    rows = max(5, min(200, int(rows)))
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    return cols, rows


def main():
    # argv: cwd shell cols rows. All four are chosen by the sidecar,
    # never by the browser: cwd is confined to the project, shell is a
    # fixed /bin/bash or /bin/sh.
    cwd, shell = sys.argv[1], sys.argv[2]
    cols, rows = int(sys.argv[3]), int(sys.argv[4])

    master, slave = pty.openpty()
    set_winsize(slave, cols, rows)

    def become_controlling():
        os.setsid()
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)

    argv = [shell, "-i"]
    if os.path.basename(shell) == "bash":
        rcfile = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                              "terminal.bashrc")
        if os.path.exists(rcfile):
            argv = [shell, "--noprofile", "--rcfile", rcfile, "-i"]
    child = subprocess.Popen(
        argv,
        cwd=cwd,
        stdin=slave,
        stdout=slave,
        stderr=slave,
        preexec_fn=become_controlling,
        close_fds=True,
    )
    os.close(slave)
    os.set_blocking(master, False)
    os.set_blocking(0, False)

    command_buffer = b""
    stop_deadline = None
    exit_status = None

    def request_stop():
        nonlocal stop_deadline
        if stop_deadline is None:
            stop_deadline = time.time() + 0.5
            try:
                os.killpg(child.pid, signal.SIGHUP)
            except OSError:
                pass

    def handle_command(line):
        try:
            command = json.loads(line)
        except ValueError:
            return
        kind = command.get("type")
        if kind == "input":
            try:
                data = base64.b64decode(command.get("data", ""), validate=True)
            except ValueError:
                return
            if data:
                try:
                    os.write(master, data)
                except OSError:
                    pass
        elif kind == "resize":
            try:
                set_winsize(master, command.get("cols", cols), command.get("rows", rows))
                os.killpg(child.pid, signal.SIGWINCH)
            except (OSError, ValueError):
                pass
        elif kind == "stop":
            request_stop()

    while True:
        # Reap the shell as soon as it exits, but keep draining the
        # master until EOF so the last output is not lost.
        if exit_status is None:
            done, status = os.waitpid(child.pid, os.WNOHANG)
            if done:
                exit_status = status
        if stop_deadline is not None and exit_status is None \
                and time.time() >= stop_deadline:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except OSError:
                pass
            stop_deadline = None
        readable, _, _ = select.select([master, 0], [], [], 0.1)
        if master in readable:
            try:
                chunk = os.read(master, 65536)
            except OSError:
                chunk = b""
            if chunk:
                emit({"type": "output",
                      "data": base64.b64encode(chunk).decode("ascii")})
                continue
            if exit_status is not None:
                break
        if 0 in readable:
            try:
                chunk = os.read(0, 65536)
            except OSError:
                chunk = b""
            if not chunk:
                # Sidecar went away: do not leave an orphan shell.
                request_stop()
            else:
                command_buffer += chunk
                while b"\n" in command_buffer:
                    line, command_buffer = command_buffer.split(b"\n", 1)
                    if line.strip():
                        handle_command(line)
        if exit_status is not None and master not in readable:
            break

    try:
        os.close(master)
    except OSError:
        pass
    if exit_status is None:
        try:
            _, exit_status = os.waitpid(child.pid, 0)
        except ChildProcessError:
            exit_status = 0
    if os.WIFSIGNALED(exit_status):
        emit({"type": "exit", "code": None, "signal": os.WTERMSIG(exit_status)})
    else:
        emit({"type": "exit", "code": os.WEXITSTATUS(exit_status), "signal": None})


if __name__ == "__main__":
    main()
