import React from "react";
import ReactDOM from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App";
import { shouldRegisterPwaServiceWorker } from "./core/pwa";
import "./styles/tokens.css";

if (shouldRegisterPwaServiceWorker({
  production: import.meta.env.PROD,
  serviceWorkerSupported: "serviceWorker" in navigator,
  nativeDesktop: isTauri(),
})) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, {
      scope: import.meta.env.BASE_URL,
    }).catch(() => {
      // PWA enhancements are optional; the local app remains usable without them.
    });
  });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode><App /></React.StrictMode>,
);
