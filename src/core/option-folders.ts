// The shape of a design option's folder (D-515): `design/<area>/.../options/<name>`, each segment
// a plain name and none `.` or `..`. The task file's check reads it for a Designer task's
// approved option (src/adapters/agent-runtime/kubernetes/task.ts), and the OpenCode image's
// wrapper before it removes the option folders beside the approved one
// (src/agent-images/opencode/unpicked-options.ts). One file with no imports, so every agent image
// can copy it.

const OPTION_FOLDER =
  /^design\/(?:[A-Za-z0-9_][A-Za-z0-9._-]*\/)+options\/[A-Za-z0-9_][A-Za-z0-9._-]*$/;

/** Whether a path is a design option's folder. */
export function isOptionFolder(path: string): boolean {
  return (
    OPTION_FOLDER.test(path) &&
    !path.split("/").some((segment) => segment === "." || segment === "..")
  );
}
