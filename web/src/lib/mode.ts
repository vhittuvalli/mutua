/**
 * Which chain the site talks to:
 * - "sandbox" (default): a private chain in this browser tab with bot members and a clock you
 *   can fast-forward. Nothing to install.
 * - "live": the real deployment on Base Sepolia, through the visitor's own wallet.
 * The choice is kept in localStorage; switching reloads the page so every module sees one mode.
 */
export type Mode = "sandbox" | "live";

const KEY = "mutua-mode";

export const mode: Mode =
  typeof window !== "undefined" && window.localStorage.getItem(KEY) === "live" ? "live" : "sandbox";

export function switchMode(next: Mode) {
  window.localStorage.setItem(KEY, next);
  window.location.reload();
}
