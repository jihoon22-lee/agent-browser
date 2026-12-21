import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../sidepanel/style.css";
import "./style.css";
import { CanvasApp } from "./canvas";

const params = new URLSearchParams(window.location.search);
const canvasId = params.get("id") ?? "";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CanvasApp canvasId={canvasId} />
  </StrictMode>,
);
