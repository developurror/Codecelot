// Pure per-file undo/redo stacks for the editor. No React, no storage:
// the caller keeps one EditHistory per file path and persists the whole
// record (serializeHistories) wherever it likes, so undo survives save
// and reload. Every function returns a new history and never mutates
// its input.

// EditState is one snapshot of a file: its full text and where the
// caret was, so undo also puts the caret back.
export interface EditState {
  text: string;
  caret: number;
}

// EditHistory is the undo stack for one file. past is oldest first,
// future is next-redo first. lastEditAt is the time (ms) of the last
// text change, used to group typing bursts; 0 means no edit yet, or
// grouping was reset by undo/redo.
export interface EditHistory {
  past: EditState[];
  present: EditState;
  future: EditState[];
  lastEditAt: number;
}

// At most 100 undo steps per file.
const maxPastEntries = 100;
// Past plus future text per file stays under about 600k characters;
// the oldest past entries go first when trimming.
const maxHistoryChars = 600_000;
// The serialized record for all files stays under about 1.5M
// characters, well inside localStorage limits.
const maxSerializedChars = 1_500_000;
// A change counts as small (groupable) when at most 40 characters were
// added plus removed in the changed region.
const maxGroupedChangeChars = 40;
const serializedVersion = 1;

// clampCaret keeps a caret inside its text: a whole number from 0 to
// the text length. Anything not a finite number becomes 0.
function clampCaret(caret: number, text: string): number {
  if (!Number.isFinite(caret)) return 0;
  return Math.min(Math.max(Math.floor(caret), 0), text.length);
}

// cleanTime keeps a timestamp usable: finite and not negative, else 0.
function cleanTime(time: number): number {
  return Number.isFinite(time) && time > 0 ? time : 0;
}

// copyState returns a fresh state with a clamped caret.
function copyState(state: EditState): EditState {
  return { text: state.text, caret: clampCaret(state.caret, state.text) };
}

// totalChars sums the text lengths of a list of states.
function totalChars(states: EditState[]): number {
  return states.reduce((sum, state) => sum + state.text.length, 0);
}

// trimStacks copies past/future and enforces the caps: at most 100
// entries each, past plus future under the character cap, dropping
// the oldest past entries first and the farthest future entries last.
// Returns { past, future }.
function trimStacks(
  past: EditState[],
  future: EditState[],
): { past: EditState[]; future: EditState[] } {
  const trimmedPast = past.slice(-maxPastEntries);
  const trimmedFuture = future.slice(0, maxPastEntries);
  let chars = totalChars(trimmedPast) + totalChars(trimmedFuture);
  while (chars > maxHistoryChars && trimmedPast.length > 0) {
    chars -= trimmedPast[0].text.length;
    trimmedPast.shift();
  }
  while (chars > maxHistoryChars && trimmedFuture.length > 0) {
    chars -= trimmedFuture[trimmedFuture.length - 1].text.length;
    trimmedFuture.pop();
  }
  return { past: trimmedPast, future: trimmedFuture };
}

// newEditHistory starts a stack for a file with the given text.
// caret defaults to 0 and now (ms) to 0, meaning no edit recorded yet.
export function newEditHistory(text: string, caret = 0, now = 0): EditHistory {
  return {
    past: [],
    present: { text, caret: clampCaret(caret, text) },
    future: [],
    lastEditAt: cleanTime(now),
  };
}

// changedRegion finds where oldText and newText differ by trimming the
// shared start and end. Returns { start, removed, added }: the index
// the change starts at and the old/new text inside the change.
function changedRegion(
  oldText: string,
  newText: string,
): { start: number; removed: string; added: string } {
  const shortest = Math.min(oldText.length, newText.length);
  let start = 0;
  while (start < shortest && oldText[start] === newText[start]) start += 1;
  let oldEnd = oldText.length;
  let newEnd = newText.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    oldText[oldEnd - 1] === newText[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return {
    start,
    removed: oldText.slice(start, oldEnd),
    added: newText.slice(start, newEnd),
  };
}

// isGroupedChange decides whether a text change joins the current
// typing burst instead of becoming its own undo step. It groups only
// when all of these hold: the last edit was within groupMs, a burst is
// already open (past is not empty, so the state before the burst is
// saved) and no redo is pending, the change is small (at most 40
// characters added plus removed, which also catches a large paste or
// a same-length replacement), no newline was added or removed and the
// change does not start right after a newline (so each line starts a
// fresh step), and the change is near the previous caret (so clicking
// elsewhere and typing starts a fresh step).
function isGroupedChange(
  history: EditHistory,
  text: string,
  now: number,
  groupMs: number,
): boolean {
  if (history.past.length === 0 || history.future.length > 0) return false;
  if (history.lastEditAt <= 0) return false;
  const elapsed = now - history.lastEditAt;
  if (elapsed < 0 || elapsed > groupMs) return false;
  const change = changedRegion(history.present.text, text);
  if (change.removed.length + change.added.length > maxGroupedChangeChars) {
    return false;
  }
  if (change.removed.includes("\n") || change.added.includes("\n")) return false;
  if (change.start > 0 && history.present.text[change.start - 1] === "\n") {
    return false;
  }
  const caret = history.present.caret;
  const changeEnd = change.start + change.removed.length;
  const caretDistance =
    caret < change.start
      ? change.start - caret
      : caret > changeEnd
        ? caret - changeEnd
        : 0;
  return caretDistance <= maxGroupedChangeChars;
}

// recordEdit returns the history after the file text became text with
// the caret at caret, at time now (ms). Same text only moves the caret
// and leaves the stacks and lastEditAt alone. A small change within
// groupMs of the last edit replaces present, so a typing burst is one
// undo step (see isGroupedChange for the exact rules); any other
// change pushes the old present onto past and clears future.
export function recordEdit(
  history: EditHistory,
  text: string,
  caret: number,
  now: number,
  groupMs = 900,
): EditHistory {
  const present = { text, caret: clampCaret(caret, text) };
  if (text === history.present.text) {
    return { ...history, present };
  }
  const grouped = isGroupedChange(history, text, now, groupMs);
  const stacks = trimStacks(
    grouped ? history.past : [...history.past, copyState(history.present)],
    [],
  );
  return { ...stacks, present, lastEditAt: cleanTime(now) };
}

// undoEdit steps one state back: present moves to the front of future
// and the newest past state becomes present. Returns null when there
// is nothing to undo. lastEditAt resets to 0 so the next edit starts
// a fresh step instead of grouping into the state landed on.
export function undoEdit(history: EditHistory): EditHistory | null {
  if (history.past.length === 0) return null;
  const present = copyState(history.past[history.past.length - 1]);
  const stacks = trimStacks(history.past.slice(0, -1), [
    copyState(history.present),
    ...history.future,
  ]);
  return { ...stacks, present, lastEditAt: 0 };
}

// redoEdit steps one state forward, the mirror of undoEdit. Returns
// null when there is nothing to redo.
export function redoEdit(history: EditHistory): EditHistory | null {
  if (history.future.length === 0) return null;
  const present = copyState(history.future[0]);
  const stacks = trimStacks(
    [...history.past, copyState(history.present)],
    history.future.slice(1),
  );
  return { ...stacks, present, lastEditAt: 0 };
}

// canUndo reports whether undoEdit would return a history.
export function canUndo(history: EditHistory): boolean {
  return history.past.length > 0;
}

// canRedo reports whether redoEdit would return a history.
export function canRedo(history: EditHistory): boolean {
  return history.future.length > 0;
}

// cleanHistory copies a history with clamped carets and caps enforced,
// for storing. The input is not mutated.
function cleanHistory(history: EditHistory): EditHistory {
  const stacks = trimStacks(
    history.past.map(copyState),
    history.future.map(copyState),
  );
  return {
    ...stacks,
    present: copyState(history.present),
    lastEditAt: cleanTime(history.lastEditAt),
  };
}

// serializeHistories turns the per-file histories into one JSON string
// with a version field. When the string would pass about 1.5M
// characters it trims, least recently edited file first: first that
// file's oldest past entries, then its farthest future entries, and
// only when no stack entries are left anywhere does it drop whole
// files, again least recently edited first. Present states are kept
// as long as possible. Inputs are not mutated.
export function serializeHistories(
  histories: Record<string, EditHistory>,
): string {
  const working = new Map<string, EditHistory>();
  for (const [path, history] of Object.entries(histories)) {
    working.set(path, cleanHistory(history));
  }
  // Trimming order: least recently edited first, ties keep input order.
  const oldestFirst = [...working.entries()].sort(
    (left, right) => left[1].lastEditAt - right[1].lastEditAt,
  );

  const toJson = () =>
    JSON.stringify({
      version: serializedVersion,
      histories: Object.fromEntries(working),
    });

  let serialized = toJson();
  while (serialized.length > maxSerializedChars) {
    let removedChars = 0;
    const excess = serialized.length - maxSerializedChars;
    // Drop stack entries, oldest file first, until the excess is covered.
    for (const [path] of oldestFirst) {
      const history = working.get(path);
      if (!history) continue;
      while (removedChars < excess && history.past.length > 0) {
        removedChars += history.past[0].text.length + 32;
        history.past.shift();
      }
      while (removedChars < excess && history.future.length > 0) {
        removedChars += history.future[history.future.length - 1].text.length + 32;
        history.future.pop();
      }
      if (removedChars >= excess) break;
    }
    // No stack entries left anywhere: drop whole files, oldest first.
    if (removedChars === 0) {
      for (const [path] of oldestFirst) {
        const history = working.get(path);
        if (!history || removedChars >= excess) continue;
        removedChars += path.length + history.present.text.length + 64;
        working.delete(path);
      }
    }
    if (removedChars === 0) break;
    serialized = toJson();
  }
  return serialized;
}

// sanitizeState checks one saved state: text must be a string, caret
// becomes a clamped whole number (0 when missing or not a number).
// Returns the state, or null when the text is not usable.
function sanitizeState(saved: unknown): EditState | null {
  if (typeof saved !== "object" || saved === null) return null;
  const { text, caret } = saved as { text?: unknown; caret?: unknown };
  if (typeof text !== "string") return null;
  return { text, caret: clampCaret(typeof caret === "number" ? caret : 0, text) };
}

// sanitizeStack keeps the usable states from a saved past/future list;
// anything that is not a list becomes an empty stack.
function sanitizeStack(saved: unknown): EditState[] {
  if (!Array.isArray(saved)) return [];
  const states: EditState[] = [];
  for (const entry of saved) {
    const state = sanitizeState(entry);
    if (state) states.push(state);
  }
  return states;
}

// sanitizeHistory checks one saved history. Returns null when there is
// no usable present state; stacks and lastEditAt are cleaned and the
// caps enforced.
function sanitizeHistory(saved: unknown): EditHistory | null {
  if (typeof saved !== "object" || saved === null) return null;
  const entry = saved as {
    past?: unknown;
    present?: unknown;
    future?: unknown;
    lastEditAt?: unknown;
  };
  const present = sanitizeState(entry.present);
  if (!present) return null;
  const stacks = trimStacks(
    sanitizeStack(entry.past),
    sanitizeStack(entry.future),
  );
  return {
    ...stacks,
    present,
    lastEditAt: cleanTime(
      typeof entry.lastEditAt === "number" ? entry.lastEditAt : 0,
    ),
  };
}

// parseHistories reads back what serializeHistories wrote. It never
// throws: missing, unparsable, wrong-version, or wrongly shaped input
// gives an empty record, and each history inside is sanitized on its
// own, so one bad entry does not lose the others. A bare record of
// histories without the version wrapper is also accepted.
export function parseHistories(raw: string | null): Record<string, EditHistory> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  const wrapper = parsed as { version?: unknown; histories?: unknown };
  let saved: Record<string, unknown>;
  if ("histories" in wrapper || "version" in wrapper) {
    if (wrapper.version !== undefined && wrapper.version !== serializedVersion) {
      return {};
    }
    if (
      typeof wrapper.histories !== "object" ||
      wrapper.histories === null ||
      Array.isArray(wrapper.histories)
    ) {
      return {};
    }
    saved = wrapper.histories as Record<string, unknown>;
  } else {
    saved = parsed as Record<string, unknown>;
  }
  const entries: [string, EditHistory][] = [];
  for (const [path, entry] of Object.entries(saved)) {
    if (!path) continue;
    const history = sanitizeHistory(entry);
    if (history) entries.push([path, history]);
  }
  return Object.fromEntries(entries);
}

// reconcileHistory matches a saved history against the text a file
// actually has when it is opened. No saved history, or a present that
// does not match currentText (the file changed outside the editor, or
// a draft was lost), starts a fresh history: keeping the old stacks
// would let undo silently land on a state of a different file text.
// When present matches, the history is returned as-is, so undo after
// reload reaches the pre-save states.
export function reconcileHistory(
  history: EditHistory | undefined,
  currentText: string,
): EditHistory {
  if (!history || history.present.text !== currentText) {
    return newEditHistory(currentText);
  }
  return history;
}
