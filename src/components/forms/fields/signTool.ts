// The Sign button in the left rail also switches to the signature tool. That
// should only happen when someone actually asked to sign, so our own buttons
// say so here first; any other switch to the tool falls back to the default.

let requested: string | null = null;

export function requestSignTool(tool: string): void {
  requested = tool;
}

export function takeSignToolRequest(tool: string): boolean {
  const asked = requested === tool;
  requested = null;
  return asked;
}
