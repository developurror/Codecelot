// Pure graph pointer decisions: a left-click on empty graph deselects,
// a drag-pan does not. Right/middle pan never deselects.

// panMoved reports whether a pan drag passed the click threshold (px).
export function panMoved(startX: number, startY: number, x: number, y: number): boolean {
  return Math.hypot(x - startX, y - startY) > 4;
}

export interface PanRelease {
  button: number;
  moved: boolean;
  deselectOnClick: boolean;
}

// shouldDeselectOnPanRelease is true only for an unmoved left-click that
// started on empty graph background.
export function shouldDeselectOnPanRelease(release: PanRelease): boolean {
  return release.button === 0 && release.deselectOnClick && !release.moved;
}
