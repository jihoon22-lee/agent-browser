import type { Harness } from "./types";

const KINDS: Readonly<Record<string, string>> = { windows: "Windows", wsl: "WSL", external: "실행 중인 서버" };
/** Where a profile's harness runs. */
export const kindName = (kind: string) => KINDS[kind] ?? kind;
export const harnessName = (h?: Harness) => (h === "pi" ? "Pi" : h === "omp" ? "OMP" : "OpenCode");
export const stdioHarness = (h?: Harness) => h === "pi" || h === "omp";
