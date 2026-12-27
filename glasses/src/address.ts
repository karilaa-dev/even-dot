import { validToken } from "./api.ts";

export interface Pairing {
  server: string;
  token: string;
}

// Only development may omit the package's network permissions.
export function serverAddress(input: string, allowed: readonly string[] | undefined): string {
  const raw = input.trim();
  const invalid = new Error("Enter your server’s HTTPS address or Chat Completions URL.");
  if (!raw || /[\s\\?#*]/.test(raw) || raw.startsWith("/") || /(^|\/)\.{1,2}(\/|$)/.test(raw)) throw invalid;
  const address = raw.includes("://") ? raw : "https://" + raw;
  if (!/^https?:\/\/[^/@]+(?:\/.*)?$/i.test(address)) throw invalid;
  let url: URL;
  try { url = new URL(address); } catch { throw invalid; }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(allowed === undefined && local && url.protocol === "http:")) throw invalid;
  if (url.username || url.password || !url.hostname || /%2e|%2f|%5c/i.test(raw)) throw invalid;
  if (allowed && !allowed.includes(url.origin)) {
    throw new Error("This build has no network permission for that server. Repackage Even Dot with its HTTPS address.");
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\/v1(?:\/chat\/completions)?$/, "");
  return url.origin + path;
}

// Packing accepts HTTPS addresses only, including the URL on the pairing page.
export function packageOrigins(addresses: string[]): string[] {
  if (!addresses.length) throw new Error("Supply at least one HTTPS server address.");
  return [...new Set(addresses.map(address => {
    const url = new URL(serverAddress(address, undefined));
    if (url.protocol !== "https:") throw new Error("Packages require HTTPS.");
    return url.origin;
  }))];
}

export function readPairing(raw: string, allowed: readonly string[] | undefined): Pairing | undefined {
  try {
    const { server, token } = JSON.parse(raw);
    if (typeof server === "string" && serverAddress(server, allowed) === server &&
        typeof token === "string" && validToken(token)) return { server, token };
  } catch { /* Removed origin, invalid address or incomplete saved connection. */ }
}
