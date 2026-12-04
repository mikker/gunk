// Registers the service worker (sw.ts). main.tsx calls this in production
// builds only: a dev server has no /_/sw.js.
//
// It doesn't import policy.ts on purpose: anything the app and the worker
// share becomes a chunk sw.js would have to import (vite.config.ts refuses).

export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator) || !isSecureContext) return;
  addEventListener("load", () => {
    navigator.serviceWorker.register("/_/sw.js", { scope: "/_/" }).catch((e: unknown) => {
      console.warn("service worker registration failed", e);
    });
  });
}
