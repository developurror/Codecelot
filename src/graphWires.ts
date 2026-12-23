// Graph wire geometry. Anchors come from measured box rectangles,
// never fixed height guesses: a box grows when live/run status lines
// appear, and a wire pinned to y+90 then ends in mid-air.

export interface GraphRect { x: number; y: number; width: number; height: number }

// dedupeWirePairs drops repeated from->to pairs. A block calling the
// same name twice produced duplicate React keys, and React then kept
// stale paths across file switches (wires stuck/disconnected).
export function dedupeWirePairs<T extends { fromId: string; toId: string }>(pairs: T[]): T[] {
  const seen = new Set<string>();
  return pairs.filter((pair) => {
    const key = `${pair.fromId}->${pair.toId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// rectWirePath anchors on the sides facing each other: mostly
// horizontal neighbours connect right-to-left (or left-to-right),
// stacked boxes connect bottom-to-top. Endpoints sit exactly on the
// measured box edges, so drag/fit/file-switch cannot detach them.
export function rectWirePath(from: GraphRect, to: GraphRect): string {
  const fromCenterX = from.x + from.width / 2;
  const fromCenterY = from.y + from.height / 2;
  const toCenterX = to.x + to.width / 2;
  const toCenterY = to.y + to.height / 2;
  const deltaX = toCenterX - fromCenterX;
  const deltaY = toCenterY - fromCenterY;
  if (Math.abs(deltaX) >= Math.abs(deltaY)) {
    const startX = deltaX >= 0 ? from.x + from.width : from.x;
    const endX = deltaX >= 0 ? to.x : to.x + to.width;
    const bend = Math.max(40, Math.abs(endX - startX) / 2);
    const direction = deltaX >= 0 ? 1 : -1;
    return `M ${startX} ${fromCenterY} C ${startX + bend * direction} ${fromCenterY}, ${endX - bend * direction} ${toCenterY}, ${endX} ${toCenterY}`;
  }
  const startY = deltaY >= 0 ? from.y + from.height : from.y;
  const endY = deltaY >= 0 ? to.y : to.y + to.height;
  const bend = Math.max(40, Math.abs(endY - startY) / 2);
  const direction = deltaY >= 0 ? 1 : -1;
  return `M ${fromCenterX} ${startY} C ${fromCenterX} ${startY + bend * direction}, ${toCenterX} ${endY - bend * direction}, ${toCenterX} ${endY}`;
}

// externalWirePath connects a caller circle to its entry box using
// the measured entry height: incoming drops into the top edge,
// outgoing leaves the bottom edge. Circle ring centre is passed in
// because the ring sits at the top of its label column.
export function externalWirePath(
  circle: { centerX: number; ringTop: number; ringBottom: number },
  entry: GraphRect,
  direction: "incoming" | "outgoing",
): string {
  const entryCenterX = entry.x + entry.width / 2;
  const startX = direction === "incoming" ? circle.centerX : entryCenterX;
  const startY = direction === "incoming" ? circle.ringBottom : entry.y + entry.height;
  const endX = direction === "incoming" ? entryCenterX : circle.centerX;
  const endY = direction === "incoming" ? entry.y : circle.ringTop;
  const bend = Math.max(40, Math.abs(endY - startY) / 2);
  const sign = endY >= startY ? 1 : -1;
  return `M ${startX} ${startY} C ${startX} ${startY + bend * sign}, ${endX} ${endY - bend * sign}, ${endX} ${endY}`;
}
