import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

// Prevent mouse wheel from changing number input values
document.addEventListener("wheel", (e) => {
  const target = e.target as HTMLElement;
  if (target.tagName === "INPUT" && (target as HTMLInputElement).type === "number") {
    target.blur();
  }
}, { passive: true });

createRoot(document.getElementById("root")!).render(<App />);

// After a Cloudflare deploy, open tabs keep old JS that points at deleted
// hashed chunks ("Failed to fetch dynamically imported module"). Reload once
// per short window so we do not loop if the new build is also broken.
const CHUNK_RELOAD_KEY = "phpl_chunk_reload_at";
const reloadForStaleChunk = () => {
  const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
  const now = Date.now();
  if (now - last < 15_000) return;
  sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
  window.location.reload();
};
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  reloadForStaleChunk();
});
window.addEventListener("unhandledrejection", (event) => {
  const msg = String((event.reason as any)?.message || event.reason || "");
  if (!/Failed to fetch dynamically imported module/i.test(msg)) return;
  reloadForStaleChunk();
});

// Drop any third-party "Edit with …" badge if an old host injects one.
const stripForeignBadges = () => {
  document.querySelectorAll(
    'a[href*="lovable.dev"], a[href*="lovable.app"], a[href*="lovableproject.com"], iframe[src*="lovable"], [data-lovable], #lovable-badge',
  ).forEach((el) => el.remove());
};
stripForeignBadges();
new MutationObserver(stripForeignBadges).observe(document.documentElement, { childList: true, subtree: true });

// Drop leftover PWA workers from older hosts so they cannot serve HTML as JS.
navigator.serviceWorker?.getRegistrations().then((regs) => {
  regs.forEach((r) => r.unregister());
});
if ("caches" in window) {
  caches.keys().then((keys) => keys.forEach((k) => caches.delete(k)));
}
