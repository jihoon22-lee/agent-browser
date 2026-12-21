import manifest from "../public/manifest.json";
import { harnessName } from "../src/agents/harness";

it("asks for the debugger and contextMenus permissions and offers tab groups only as optional", () => {
  expect(manifest.permissions).toContain("debugger");
  expect(manifest.permissions).toContain("contextMenus");
  expect(manifest.optional_permissions).toContain("tabGroups");
  expect(manifest.permissions).not.toContain("tabGroups");
});

it("names all supported harnesses in the Chrome extension listing", () => {
  for (const harness of ["opencode", "pi", "omp"] as const) {
    expect(manifest.description).toContain(harnessName(harness));
  }
});
