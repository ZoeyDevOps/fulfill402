import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ReplayApp } from "./Replay.tsx";
import "../src/styles.css";
import "./replay.css";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ReplayApp />
    </StrictMode>,
  );
}
