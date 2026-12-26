import { BridgeError, turnID, type Answer, type Bridge } from "./api.ts";
import { pages, type Frame, type Gesture, type Glasses } from "./display.ts";
import { Clip, seconds } from "./voice.ts";

type Paged = { pages: string[]; page: number };
type Reader = Paged & Answer & {
  kind: "read";
  note: string;
  expires: number;
  checks: number;
};
type Screen =
  | { kind: "home" }
  | { kind: "record"; clip: Clip; start: number }
  | { kind: "transcribe"; cancel: AbortController }
  | { kind: "review"; text: string; visible: boolean } & Paged
  | { kind: "send"; text: string; start: number }
  | { kind: "lookup" }
  | { kind: "notice"; message: string; recover?: string }
  | Reader;

const interval = [2, 4, 8, 15, 30, 60];
const elapsed = (start: number) => Math.max(0, Math.floor((Date.now() - start) / 1000));
const count = (s: Paged) => s.pages.length > 1 ? "   ·   " + (s.page + 1) + " / " + s.pages.length : "";
const message = (error: unknown) => error instanceof BridgeError ? error.message : "Check Even App and try again.";

function frame(s: Screen, voice: boolean): Frame {
  switch (s.kind) {
    case "home": return {
      title: "Dot   ·   Ready",
      body: voice ? "Tap to talk. Tap again to finish.\nOr hold to talk and release to review.\n\nSwipe down for the latest reply."
        : "Type a question in Even App.\n\nSwipe down for the latest reply.",
      hint: "Double-tap to exit",
    };
    case "record": return {
      title: s.start ? "Dot   ·   Listening   ·   " + elapsed(s.start) + " / " + seconds + " s" : "Dot   ·   Opening mic",
      body: s.start ? (s.clip.held ? "Release to review your question." : "Tap to finish and review your question.")
        : "Allow microphone access in Even App if asked.",
      hint: "Double-tap to cancel",
    };
    case "transcribe": return {
      title: "Dot   ·   Transcribing", body: "Turning speech into text…", hint: "Double-tap to cancel",
    };
    case "review": return {
      title: "Review question" + count(s), body: s.pages[s.page],
      hint: s.pages.length > 1 ? "Swipe to read   ·   Tap to send   ·   Double-tap to discard"
        : "Tap to send   ·   Double-tap to discard",
    };
    case "send": return {
      title: "Dot   ·   Waiting for reply   ·   " + elapsed(s.start) + " s",
      body: s.text, hint: "Double-tap to exit   ·   The request will continue",
    };
    case "lookup": return { title: "Dot", body: "Checking for replies…", hint: "Double-tap to go back" };
    case "notice": return {
      title: "Dot", body: s.message, hint: s.recover ? "Tap to check   ·   Double-tap to go back" : "Tap to go back",
    };
    case "read": {
      const more = s.page + 1 < s.pages.length;
      return {
        title: "Dot" + count(s) + (s.note ? "   ·   " + s.note : ""),
        body: s.pages[s.page],
        hint: (more ? "Swipe for more" : "Swipe down to check") + (voice ? "   ·   Tap to reply" : "   ·   Double-tap for home"),
      };
    }
  }
}

export class Session {
  private readonly api: Bridge;
  private readonly glasses: Glasses;
  private readonly voice: boolean;
  private readonly warn: (text: string) => void;
  private screen: Screen = { kind: "home" };
  private previous?: Reader;
  private active = true;
  private closed = false;
  private revision = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private checking?: Promise<void>;
  private closing?: Promise<boolean>;

  constructor(api: Bridge, glasses: Glasses, voice: boolean, warn: (text: string) => void) {
    this.api = api;
    this.glasses = glasses;
    this.voice = voice;
    this.warn = warn;
    this.paint();
  }

  private paint(force = false) {
    if (!this.active) return;
    const s = this.screen;
    const revision = ++this.revision;
    if (s.kind === "review") s.visible = false;
    void this.glasses.show(frame(s, this.voice), force).then(ok => {
      if (revision !== this.revision || !this.active) return;
      if (!ok) {
        if (s.kind === "record") this.cancel();
        this.warn("Could not refresh the glasses. Reconnect them and reopen Even Dot.");
      }
      if (s.kind === "review" && ok) s.visible = true;
    });
  }

  private show(s: Screen) {
    clearTimeout(this.timer);
    this.screen = s;
    this.paint();
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    const s = this.screen;
    if (!this.active) return;
    if (s.kind === "read" && !this.checking && s.expires > Date.now()) {
      const delay = interval[Math.min(s.checks, interval.length - 1)] * 1000;
      this.timer = setTimeout(() => {
        if (Date.now() < s.expires) this.refresh(s, false);
      }, delay);
    } else if (s.kind === "record" && !s.start) {
      this.timer = setTimeout(() => {
        this.discard(s.clip);
        this.notice("Microphone did not open. Check permissions and reopen Even Dot.");
      }, 15_000);
    } else if (s.kind === "record" || s.kind === "send") {
      this.timer = setTimeout(() => {
        if (s.kind === "record" && s.start && elapsed(s.start) >= seconds) void this.finish(s.clip);
        else {
          this.paint();
          this.schedule();
        }
      }, s.kind === "record" ? 1000 : 5000);
    }
  }

  private notice(text: string, recover?: string) {
    this.show({ kind: "notice", message: text, recover });
  }

  private back() {
    this.show(this.previous ?? { kind: "home" });
    this.previous = undefined;
  }

  private stop(clip: Clip) {
    const closing = this.closing = clip.close();
    void closing.then(ok => {
      if (this.closing === closing) this.closing = undefined;
      if (!ok) this.warn("Could not confirm microphone shutdown. Close Even Dot on your phone.");
    });
    return closing;
  }

  private discard(clip: Clip) {
    void this.stop(clip);
    clip.clear();
  }

  private cancel() {
    const s = this.screen;
    if (s.kind === "record") this.discard(s.clip);
    if (s.kind === "transcribe") s.cancel.abort();
    this.back();
  }

  private async record(held: boolean) {
    const before = this.screen;
    if (!this.voice) return;
    if (before.kind === "read") this.previous = before;
    const clip = new Clip(this.glasses, held, this.closing);
    const recording: Screen = { kind: "record", clip, start: 0 };
    this.show(recording);
    const ok = await clip.opened;
    if (this.screen !== recording) return;
    if (!ok) {
      this.discard(clip);
      this.notice("Microphone unavailable. Check G2 permissions in Even App.");
      return;
    }
    recording.start = Date.now();
    this.paint();
    this.schedule();
  }

  audio(bytes: Uint8Array) {
    const s = this.screen;
    if (this.active && s.kind === "record" && s.clip.add(bytes)) void this.finish(s.clip);
  }

  private async finish(clip: Clip) {
    const reading: Screen = { kind: "transcribe", cancel: new AbortController() };
    this.show(reading);
    try {
      const ok = await this.stop(clip);
      if (this.screen !== reading) return;
      if (!ok) return this.notice("Mic did not close. Close Even Dot in Even App.");
      const pcm = clip.samples();
      if (!pcm) return this.notice("No speech detected. Speak after the mic opens.");
      const text = await this.api.transcribe(pcm, reading.cancel.signal);
      if (this.screen === reading) this.review(text);
    } catch (error) {
      if (this.screen === reading) this.notice(message(error));
    } finally {
      clip.clear();
    }
  }

  private review(text: string) {
    // Match the bridge's reserved spoken command without making it a new turn.
    if (/^[.?!]*\s*check dot replies\s*[.?!]*$/i.test(text.trim())) {
      this.latest();
      return;
    }
    this.show({ kind: "review", text, page: 0, pages: pages(text), visible: false });
  }

  type(text: string): boolean {
    const s = this.screen;
    if (!this.active || !text.trim() || (s.kind !== "home" && s.kind !== "read")) return false;
    if (s.kind === "read") this.previous = s;
    this.review(text.trim());
    return true;
  }

  private async send(text: string) {
    const turn = turnID();
    this.previous = undefined;
    const waiting: Screen = { kind: "send", text: pages(text)[0], start: Date.now() };
    this.show(waiting);
    // The server allows one turn or check. Let any GET finish before the POST.
    await this.checking;
    if (this.closed) return;
    try {
      const reply = await this.api.ask(text, turn);
      if (!this.closed) this.read({ text: reply, turn });
    } catch (error) {
      if (this.closed) return;
      if (error instanceof BridgeError && error.status >= 400 && error.status < 500) this.notice(error.message);
      else this.notice("Delivery uncertain. Check for a reply or look in ChatGPT before asking again.", turn);
    }
  }

  private read(answer: Answer) {
    this.previous = undefined;
    this.show({
      ...answer, kind: "read", page: 0, pages: pages(answer.text), checks: 0, note: "",
      expires: Date.now() + 600_000,
    });
  }

  private latest(turn?: string) {
    const lookup: Screen = { kind: "lookup" };
    this.show(lookup);
    // Even a dismissed lookup may still hold the server's one-turn lock.
    const prior = this.checking;
    const check = this.checking = (async () => {
      await prior;
      if (this.screen !== lookup) return;
      try {
        const answer = await this.api.replies(turn);
        if (this.screen !== lookup) return;
        if (answer) this.read(answer);
        else this.notice(turn ? "No matching reply yet. Check ChatGPT before asking again." : "No recent Dot reply to show.", turn);
      } catch (error) {
        if (this.screen === lookup) this.notice(message(error), turn);
      }
    })();
    void check.then(() => {
      if (this.checking !== check) return;
      this.checking = undefined;
      if (this.screen.kind === "read") this.schedule();
    });
  }

  private refresh(s: Reader, manual: boolean) {
    if (this.checking || !this.active) return;
    if (manual) {
      s.note = "Checking…";
      this.paint();
    }
    const check = this.checking = this.api.replies(s.turn).then(answer => {
      if (this.screen !== s) return;
      if (!answer) {
        s.note = "Checks ended";
        s.expires = 0;
      } else if (answer.text !== s.text) {
        s.text = answer.text;
        s.pages = pages(answer.text);
        s.page = Math.min(s.page, s.pages.length - 1);
        s.note = "Updated";
      } else if (manual || s.note === "Check failed") s.note = "Up to date";
      else return;
      this.paint();
    }).catch(error => {
      if (this.screen !== s) return;
      if (error instanceof BridgeError && error.status === 401) {
        s.expires = 0;
        s.note = "Pair again in Even App";
      } else s.note = "Check failed";
      this.paint();
    }).finally(() => {
      if (this.checking !== check) return;
      this.checking = undefined;
      s.checks++;
      if (this.screen.kind === "read") this.schedule();
    });
  }

  handle(action: Gesture) {
    if (this.closed) return;
    const s = this.screen;
    if (action === "exit" || action === "pause") {
      this.active = false;
      this.closed = action === "exit";
      clearTimeout(this.timer);
      if (s.kind === "record" || s.kind === "transcribe" || s.kind === "lookup") this.cancel();
      return;
    }
    if (action === "resume") {
      this.active = true;
      this.paint(true);
      if (s.kind === "read" && s.expires > Date.now()) this.refresh(s, false);
      else this.schedule();
      return;
    }
    if (!this.active) return;
    if (action === "back") {
      if (s.kind === "home" || s.kind === "send") void this.glasses.exit().catch(() => this.warn("Close Even Dot in Even App."));
      else this.cancel();
    } else if (s.kind === "record") {
      if (action === "tap" || (action === "release" && s.clip.held)) {
        if (s.start) void this.finish(s.clip);
        else {
          this.discard(s.clip);
          this.notice("Mic not ready. Wait for Listening before speaking.");
        }
      }
    } else if ((s.kind === "read" || s.kind === "home") && (action === "tap" || action === "hold")) {
      void this.record(action === "hold");
    } else if (s.kind === "home" && action === "down") {
      this.latest();
    } else if (s.kind === "review" && action === "tap" && s.visible) {
      void this.send(s.text);
    } else if (s.kind === "notice" && action === "tap") {
      if (s.recover) this.latest(s.recover);
      else this.back();
    } else if ((s.kind === "review" || s.kind === "read") && (action === "up" || action === "down")) {
      if (s.kind === "read" && action === "down" && s.page === s.pages.length - 1) {
        this.refresh(s, true);
      } else {
        s.page = Math.max(0, Math.min(s.pages.length - 1, s.page + (action === "down" ? 1 : -1)));
        if (s.kind === "read") s.note = "";
        this.paint();
      }
    }
  }
}
