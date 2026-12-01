import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "./global.css";
import { followNewSignIn, readPageKey } from "./pageKey.js";

// Takes the key out of the address before anything renders.
readPageKey();
followNewSignIn();

// Lets the browser install the dashboard as an app and show a page when the tool isn't
// running (FR-49). The dashboard works the same without it.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
