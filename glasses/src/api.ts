export interface Answer {
  turn: string;
  text: string;
}

export interface Bridge {
  connect(): Promise<boolean>;
  transcribe(pcm: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<string>;
  ask(text: string, turn: string): Promise<string>;
  replies(turn?: string): Promise<Answer | null>;
}

export class BridgeError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function turnID(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
}

export const validToken = (token: string) => /^[a-zA-Z0-9_-]{32,128}$/.test(token);

const invalid = () => new BridgeError(0, "Unexpected response. Check the bridge version.");
const textOnly = (value: unknown) => {
  if (typeof value !== "string" || !value.trim()) throw invalid();
  return value.trim();
};

export function createBridge(origin: string, token: string): Bridge {
  if (!validToken(token)) throw new BridgeError(401, "Pair with a valid connection token on your phone.");

  async function request(path: string, timeout: number, body?: string | Uint8Array<ArrayBuffer>,
                         turn?: string, cancel?: AbortSignal) {
    const headers = new Headers({ Authorization: 'Bearer ' + token });
    if (turn) headers.set("X-Even-Dot-Turn", turn);
    if (body) headers.set("Content-Type", typeof body === "string" ? "application/json" : "application/octet-stream");
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, timeout);
    cancel?.addEventListener("abort", abort, { once: true });
    try {
      if (cancel?.aborted) abort();
      const response = await fetch(origin + "/v1/" + path, {
        method: body ? "POST" : "GET", headers, body, signal: controller.signal,
        cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      });
      if (!response.ok) {
        const messages: Record<number, string> = {
          401: "Check the connection token in Even App.",
          409: path === "audio/transcriptions" ? "Voice input is busy. Try again shortly." :
            "Dot is busy. Check for a reply or try again in a minute.",
          413: "That was too long. Try a shorter question.",
          422: "No speech detected. Try speaking again.",
          503: "Voice input is off. Type a question in Even App.",
        };
        throw new BridgeError(response.status, messages[response.status] ?? "The bridge could not finish. Check Even App.");
      }
      const data = response.status === 204 ? null : await response.json();
      return { data, headers: response.headers };
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError(0, "Cannot reach the bridge. Check the server address and network.");
    } finally {
      clearTimeout(timer);
      cancel?.removeEventListener("abort", abort);
    }
  }

  return {
    async connect() {
      const { data, headers } = await request("models", 10_000);
      if (!Array.isArray(data?.data) || !data.data.some((m: { id?: string }) => m?.id === "openclaw")) throw invalid();
      const voice = headers.get("X-Even-Dot-Voice");
      if (voice !== "1" && voice !== "0") throw invalid();
      return voice === "1";
    },
    async transcribe(pcm, signal) {
      const { data } = await request("audio/transcriptions", 45_000, pcm, undefined, signal);
      return textOnly(data?.text);
    },
    async ask(text, turn) {
      const body = JSON.stringify({ model: "openclaw", stream: false, messages: [{ role: "user", content: text }] });
      // A timed-out POST may already be in the DM. Only GET is safe to repeat.
      const { data } = await request("chat/completions", 60_000, body, turn);
      return textOnly(data?.choices?.[0]?.message?.content);
    },
    async replies(turn) {
      const { data } = await request("replies", 15_000, undefined, turn);
      if (data === null) return null;
      if (typeof data?.turn !== "string" || !/^[0-9a-f]{64}$/i.test(data.turn) ||
          (turn && data.turn !== turn) || typeof data.text !== "string") throw invalid();
      return { turn: data.turn, text: data.text.trim() };
    },
  };
}
