import type { Harness } from "./types";

export const harnessName = (h?: Harness) => (h === "pi" ? "Pi" : h === "omp" ? "OMP" : "OpenCode");
export const stdioHarness = (h?: Harness) => h === "pi" || h === "omp";
