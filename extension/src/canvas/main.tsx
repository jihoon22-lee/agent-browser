import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../sidepanel/style.css";
import "./style.css";
import { CanvasApp } from "./canvas";

const params = new URLSearchParams(window.location.search);
const canvasId = params.get("id") ?? "";
const rawMode = params.get("mode");
const mode = rawMode === "audit" || rawMode === "batch" ? rawMode : "surface";
const auditId = params.get("auditId") ?? "";
const batchId = params.get("batchId") ?? "";
const playbookId = params.get("playbookId") ?? "";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CanvasApp canvasId={canvasId} mode={mode} auditId={auditId} batchId={batchId} playbookId={playbookId} />
  </StrictMode>,
);
