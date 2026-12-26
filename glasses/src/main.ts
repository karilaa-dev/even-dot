import { AudioInputSource, DeviceConnectType, waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import { BridgeError, createBridge, validToken } from "./api.ts";
import { display, gesture } from "./display.ts";
import { Session } from "./session.ts";

declare const __BRIDGE_ORIGIN__: string;
const origin = __BRIDGE_ORIGIN__;
const key = "even-dot.token." + origin;
const pair = document.querySelector<HTMLFormElement>("#pair")!;
const token = document.querySelector<HTMLInputElement>("#token")!;
const retry = document.querySelector<HTMLButtonElement>("#retry")!;
const forget = document.querySelector<HTMLButtonElement>("#forget")!;
const typing = document.querySelector<HTMLDetailsElement>("#typing")!;
const question = document.querySelector<HTMLTextAreaElement>("#question")!;
const inform = (value: string) => { document.querySelector("#status")!.textContent = value; };
document.querySelector("#host")!.textContent = new URL(origin).host;

async function main() {
  const host = await waitForEvenAppBridge();
  const glasses = display(host);
  let session: Session | undefined;
  let saved = "";
  let busy = false;
  let paused = false;
  let disconnected = false;
  let stopped = false;

  function visibility() {
    session?.handle(paused || disconnected || document.hidden ? "pause" : "resume");
  }

  function unpaired() {
    pair.hidden = false;
    forget.hidden = !saved;
    retry.hidden = !saved;
    typing.hidden = true;
    void glasses.show({
      title: "Even Dot",
      body: saved ? "Cannot reach Dot. Check your connection or pair again in Even App." :
        "Open Even Dot in Even App.\nEnter the connection token from your server.",
      hint: saved ? "Tap to reconnect   ·   Double-tap to exit" : "Double-tap to exit",
    });
  }

  async function connect(value: string) {
    if (busy || session || stopped) return;
    busy = true;
    pair.hidden = retry.hidden = forget.hidden = true;
    inform("Checking connection…");
    try {
      const api = createBridge(origin, value);
      const voice = await api.connect();
      if (stopped) return;
      if (value !== saved && !await host.setLocalStorage(key, value)) {
        throw new Error("storage");
      }
      saved = value;
      if (stopped) return;
      token.value = "";
      session = new Session(api, glasses, voice, inform);
      if (paused || disconnected || document.hidden) session.handle("pause");
      inform(voice ? "Paired. Tap your glasses to talk. Review the text and tap to send." :
        "Paired. Voice is off on this server. Type a question below.");
      typing.hidden = forget.hidden = false;
      typing.open = !voice;
    } catch (error) {
      inform(error instanceof BridgeError ? error.message : "Could not save the token. Check Even App storage.");
      unpaired();
    } finally {
      busy = false;
    }
  }

  const unsubscribe = host.onEvenHubEvent(event => {
    if (event.audioEvent) {
      if (event.audioEvent.source === AudioInputSource.Glasses) session?.audio(event.audioEvent.audioPcm);
      return;
    }
    const action = gesture(event);
    if (!action) return;
    if (action === "exit") {
      stopped = true;
      session?.handle("exit");
    } else if (action === "pause" || action === "resume") {
      paused = action === "pause";
      visibility();
    } else if (session) session.handle(action);
    else if (action === "back") void glasses.exit().catch(() => inform("Close Even Dot in Even App."));
    else if (action === "tap" && saved) void connect(saved);
  });
  const device = host.onDeviceStatusChanged(status => {
    if (status.connectType === DeviceConnectType.Disconnected || status.connectType === DeviceConnectType.ConnectionFailed ||
        status.isInCase || status.isWearing === false) {
      disconnected = true;
      visibility();
    } else if (disconnected && status.connectType === DeviceConnectType.Connected) {
      disconnected = false;
      visibility();
    }
  });
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", event => {
    if (event.persisted) return session?.handle("pause");
    stopped = true;
    session?.handle("exit");
    unsubscribe();
    device();
    document.removeEventListener("visibilitychange", visibility);
  });
  window.addEventListener("pageshow", event => { if (event.persisted) visibility(); });

  if (!await glasses.show({ title: "Even Dot", body: "Connecting…", hint: "Double-tap to exit" })) {
    inform("Could not start the G2 display. Connect your glasses and reopen Even Dot.");
    return;
  }

  pair.addEventListener("submit", event => {
    event.preventDefault();
    const value = token.value.trim();
    if (!validToken(value)) {
      token.setAttribute("aria-invalid", "true");
      token.setCustomValidity("Use the 32–128 character Even connection token from your server.");
      token.reportValidity();
      return;
    }
    void connect(value);
  });
  token.addEventListener("input", () => {
    token.setCustomValidity("");
    token.setAttribute("aria-invalid", "false");
  });
  retry.addEventListener("click", () => void connect(saved));
  forget.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    session?.handle("exit");
    session = undefined;
    token.value = question.value = "";
    const cleared = await host.setLocalStorage(key, "").catch(() => false);
    saved = "";
    inform(cleared ? "Connection forgotten." : "Could not clear saved data. Clear the app storage in Even App.");
    unpaired();
    forget.hidden = cleared;
    busy = false;
  });
  document.querySelector("#draft")!.addEventListener("submit", event => {
    event.preventDefault();
    if (session?.type(question.value)) {
      question.value = "";
      inform("Review each question on your glasses. Tap to send or double-tap to discard.");
    } else inform("Enter a question while your glasses show Ready or a reply.");
  });

  saved = await host.getLocalStorage(key).catch(() => "");
  if (saved && validToken(saved)) await connect(saved);
  else {
    saved = "";
    inform("Pair your glasses to ask Dot by voice.");
    unpaired();
  }
}

void main().catch(() => inform("Could not start Even Dot. Reopen it in Even App."));
