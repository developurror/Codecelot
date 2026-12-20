// Flexible view slots: editor, graph, and tools each sit in one slot
// (centre, left, right, top, bottom) or in their own popped-out window.
// Pure state transitions only; App.tsx renders and persists the result.

export type ViewId = "editor" | "graph" | "tools";
export type SlotId = "centre" | "left" | "right" | "top" | "bottom";

export const viewIds: ViewId[] = ["editor", "graph", "tools"];
export const slotIds: SlotId[] = ["centre", "left", "right", "top", "bottom"];

export const viewLabels: Record<ViewId, string> = {
  editor: "Text editor",
  graph: "Graph view",
  tools: "Tool view",
};
export const slotLabels: Record<SlotId, string> = {
  centre: "Centre",
  left: "Left panel",
  right: "Right panel",
  top: "Top panel",
  bottom: "Bottom panel",
};

// A move that needs the user to rehome the displaced view first. For a
// settings move nothing has moved yet (cancel reverts). For a pop-out
// return the returning view already reclaimed its slot, so the displaced
// view waits with no slot until the user picks one.
export interface PendingMove {
  view: ViewId;
  target: SlotId;
  displaced: ViewId;
  applied: boolean;
}

export interface LayoutState {
  // Where each view sits now; null while popped out or displaced-pending.
  slots: Record<ViewId, SlotId | null>;
  // Last slot each view owned; a popped-out view returns here.
  home: Record<ViewId, SlotId>;
  poppedOut: ViewId[];
  // Panel thickness in px per slot (width for left/right, height top/bottom).
  sizes: Record<SlotId, number>;
  collapsed: Record<ViewId, boolean>;
  pending: PendingMove | null;
}

export const defaultLayout = (): LayoutState => ({
  slots: { graph: "centre", editor: "bottom", tools: "right" },
  home: { graph: "centre", editor: "bottom", tools: "right" },
  poppedOut: [],
  sizes: { centre: 0, left: 360, right: 320, top: 280, bottom: 280 },
  collapsed: { editor: false, graph: false, tools: false },
  pending: null,
});

// allowedSlots: graph and editor may take centre; tools stay in panels.
export function allowedSlots(view: ViewId): SlotId[] {
  return view === "tools" ? slotIds.filter((slot) => slot !== "centre") : [...slotIds];
}

export function occupantOf(layout: LayoutState, slot: SlotId): ViewId | null {
  return viewIds.find((view) => layout.slots[view] === slot) ?? null;
}

// collapseChevron names the Font Awesome chevron direction for a side
// panel: collapse points toward its edge, restore points back toward
// the centre. Centre has no collapse control, so it returns "".
export function collapseChevron(slot: SlotId, collapsed: boolean): string {
  if (slot === "centre") return "";
  if (collapsed) {
    return slot === "left" ? "right" : slot === "right" ? "left" : slot === "top" ? "down" : "up";
  }
  return slot === "left" ? "left" : slot === "right" ? "right" : slot === "top" ? "up" : "down";
}

export function freeSlots(layout: LayoutState, view: ViewId): SlotId[] {
  return allowedSlots(view).filter((slot) => occupantOf(layout, slot) === null);
}

const clone = (layout: LayoutState): LayoutState => ({
  slots: { ...layout.slots },
  home: { ...layout.home },
  poppedOut: [...layout.poppedOut],
  sizes: { ...layout.sizes },
  collapsed: { ...layout.collapsed },
  pending: layout.pending ? { ...layout.pending } : null,
});

// moveView moves a view to a slot. Free slot: moves at once. Occupied:
// returns the layout unchanged with pending set, for the modal. Moving a
// popped-out view just changes where it will return to.
export function moveView(layout: LayoutState, view: ViewId, target: SlotId): LayoutState {
  if (!allowedSlots(view).includes(target)) return layout;
  const next = clone(layout);
  if (next.poppedOut.includes(view)) {
    next.home[view] = target;
    return next;
  }
  if (next.slots[view] === target) return next;
  const displaced = occupantOf(next, target);
  if (displaced && displaced !== view) {
    next.pending = { view, target, displaced, applied: false };
    return next;
  }
  next.slots[view] = target;
  next.home[view] = target;
  if (target === "centre") next.collapsed[view] = false;
  next.pending = null;
  return next;
}

// displacedOptions lists slots the displaced view may take: every free
// allowed slot, plus the mover's current slot (a swap) when not applied.
export function displacedOptions(layout: LayoutState): SlotId[] {
  if (!layout.pending) return [];
  const { view, displaced, applied } = layout.pending;
  const options = freeSlots(layout, displaced);
  const moverSlot = layout.slots[view];
  if (!applied && moverSlot && allowedSlots(displaced).includes(moverSlot) && !options.includes(moverSlot)) {
    options.push(moverSlot);
  }
  return options;
}

// resolvePending completes a pending move: displaced view takes the
// chosen slot, mover takes its target (unless it already reclaimed it).
export function resolvePending(layout: LayoutState, displacedSlot: SlotId): LayoutState {
  if (!layout.pending) return layout;
  const { view, target, displaced } = layout.pending;
  if (!allowedSlots(displaced).includes(displacedSlot)) return layout;
  const next = clone(layout);
  next.slots[displaced] = displacedSlot;
  next.home[displaced] = displacedSlot;
  if (displacedSlot === "centre") next.collapsed[displaced] = false;
  next.slots[view] = target;
  next.home[view] = target;
  if (target === "centre") next.collapsed[view] = false;
  next.poppedOut = next.poppedOut.filter((entry) => entry !== view && entry !== displaced);
  next.pending = null;
  return next;
}

// cancelPending drops a settings move. An applied return cannot cancel:
// the displaced view takes the first free slot instead of vanishing.
export function cancelPending(layout: LayoutState): LayoutState {
  if (!layout.pending) return layout;
  if (!layout.pending.applied) return { ...clone(layout), pending: null };
  const options = displacedOptions(layout);
  return options.length ? resolvePending(layout, options[0]) : { ...clone(layout), pending: null };
}

// popOutView frees the view's slot; home remembers where it returns.
export function popOutView(layout: LayoutState, view: ViewId): LayoutState {
  const next = clone(layout);
  if (next.slots[view]) next.home[view] = next.slots[view] as SlotId;
  next.slots[view] = null;
  next.collapsed[view] = false;
  if (!next.poppedOut.includes(view)) next.poppedOut.push(view);
  return next;
}

// returnView brings a popped-out view back to its home slot, reclaiming
// it even when another view borrowed it; that view becomes pending.
export function returnView(layout: LayoutState, view: ViewId): LayoutState {
  const next = clone(layout);
  next.poppedOut = next.poppedOut.filter((entry) => entry !== view);
  const target = next.home[view];
  const displaced = occupantOf(next, target);
  next.slots[view] = target;
  if (target === "centre") next.collapsed[view] = false;
  if (displaced && displaced !== view) {
    next.slots[displaced] = null;
    next.pending = { view, target, displaced, applied: true };
  }
  return next;
}

// sanitizeLayout repairs a saved layout: unknown values fall back, no
// two views share a slot, tools never sit in centre, sizes are clamped.
export function sanitizeLayout(raw: unknown, panelSide?: "left" | "right"): LayoutState {
  const layout = defaultLayout();
  if (panelSide === "left") {
    layout.slots.tools = "left";
    layout.home.tools = "left";
  }
  if (!raw || typeof raw !== "object") return layout;
  const saved = raw as Partial<LayoutState>;
  const used = new Set<SlotId>();
  layout.slots = { editor: null, graph: null, tools: null };
  for (const view of viewIds) {
    const slot = saved.slots?.[view];
    if (slot && allowedSlots(view).includes(slot) && !used.has(slot)) {
      layout.slots[view] = slot;
      used.add(slot);
    } else if (slot === null) {
      layout.slots[view] = null;
    }
    const home = saved.home?.[view];
    if (home && allowedSlots(view).includes(home)) layout.home[view] = home;
    else if (layout.slots[view]) layout.home[view] = layout.slots[view] as SlotId;
    if (typeof saved.collapsed?.[view] === "boolean") layout.collapsed[view] = saved.collapsed[view];
  }
  // Views left slotless without being popped out take a free slot.
  layout.poppedOut = Array.isArray(saved.poppedOut)
    ? saved.poppedOut.filter((view): view is ViewId => viewIds.includes(view as ViewId))
    : [];
  for (const view of viewIds) {
    if (!layout.slots[view] && !layout.poppedOut.includes(view)) {
      const free = freeSlots(layout, view)[0];
      if (free) {
        layout.slots[view] = free;
        layout.home[view] = free;
      } else {
        layout.poppedOut.push(view);
      }
    }
  }
  // Collapse is a side-panel state. A centre view always stays open,
  // including layouts saved before its restore control was reachable.
  for (const view of viewIds) {
    if (layout.slots[view] === "centre") layout.collapsed[view] = false;
  }
  for (const slot of slotIds) {
    const size = saved.sizes?.[slot];
    if (typeof size === "number" && Number.isFinite(size)) {
      layout.sizes[slot] = Math.min(900, Math.max(120, Math.round(size)));
    }
  }
  layout.pending = null;
  return layout;
}
