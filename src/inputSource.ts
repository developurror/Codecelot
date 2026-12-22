// Debugger input source: Auto follows the project (running -> latest
// captured real input, stopped -> guessed mocks). A manual pick is an
// override for isolated chains and resets when the project starts or
// stops, so a stale Mock pick never hides live data on the next run.
export type InputSource = "mock" | "real";
export type InputSourceOverride = InputSource | null;

export function resolveInputSource(
  override: InputSourceOverride,
  projectRunning: boolean,
): InputSource {
  return override ?? (projectRunning ? "real" : "mock");
}

export function inputSourceAutoLabel(projectRunning: boolean): string {
  return projectRunning
    ? "Auto (Real — project running)"
    : "Auto (Mock — project not running)";
}

export function inputSourceNote(
  override: InputSourceOverride,
  projectRunning: boolean,
): string {
  if (override === "mock") {
    return projectRunning
      ? "Manual override: Mock, even though the project is running. Pick Auto to follow live data."
      : "Manual override: Mock.";
  }
  if (override === "real") {
    return "Manual override: Real captured input.";
  }
  return projectRunning
    ? "Auto: project running, so runs use the latest captured real input."
    : "Auto: project not running, so runs use guessed mocks.";
}
