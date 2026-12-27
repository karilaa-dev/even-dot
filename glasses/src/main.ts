import { AudioInputSource, DeviceConnectType, waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import { BridgeError, createBridge, validToken } from "./api.ts";
import { type Pairing, readPairing, serverAddress } from "./address.ts";
import { display, gesture } from "./display.ts";
import { Session } from "./session.ts";

declare const __ALLOWED_ORIGINS__: string[];
const allowed = import.meta.env.DEV ? undefined : __ALLOWED_ORIGINS__;
const key = "even-dot.connection";
const server = document.querySelector<HTMLInputElement>("#server")!;
const addressLabel = document.querySelector<HTMLParagraphElement>("#host")!;
const reuse = document.querySelector<HTMLButtonElement>("#reuse")!;
const pair = document.querySelector<HTMLFormElement>("#pair")!;
const token = document.querySelector<HTMLInputElement>("#token")!;
const retry = document.querySelector<HTMLButtonElement>("#retry")!;
const forget = document.querySelector<HTMLButtonElement>("#forget")!;
const typing = document.querySelector<HTMLDetailsElement>("#typing")!;
const question = document.querySelector<HTMLTextAreaElement>("#question")!;
const inform = (value: string) => { document.querySelector("#status")!.textContent = value; };

async function main() {
  const host = await waitForEvenAppBridge();
  const glasses = display(host);
  let session: Session | undefined;
  let saved: Pairing | undefined;
  let legacy: Pairing | undefined;
  let busy = false;
  let paused = false;
  let disconnected = false;
  let stopped = false;

  function visibility() {
    session?.handle(paused || disconnected || document.hidden ? "pause" : "resume");
  }

  function unpaired() {
    pair.hidden = !!saved;
    addressLabel.hidden = !saved;
    forget.hidden = !saved;
    retry.hidden = !saved;
    typing.hidden = true;
    void glasses.show({
      body: saved ? "Can’t reach Dot" : "Pair your glasses in Even App",
      hint: saved ? "Tap to reconnect" : "Enter your server address and token",
    });
  }

  async function connect(connection: Pairing) {
    if (busy || session || stopped) return;
    busy = true;
    pair.hidden = retry.hidden = forget.hidden = true;
    addressLabel.textContent = connection.server;
    addressLabel.hidden = false;
    inform("Checking connection…");
    try {
      const api = createBridge(connection.server, connection.token);
      const voice = await api.connect();
      if (stopped) return;
      if (connection !== saved && !await host.setLocalStorage(key, JSON.stringify(connection))) {
        throw new Error("storage");
      }
      saved = connection;
      if (legacy?.server === connection.server) {
        await host.setLocalStorage("even-dot.token." + connection.server, "").catch(() => false);
      }
      legacy = undefined;
      reuse.hidden = true;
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

  if (!await glasses.show({ body: "Connecting…" })) {
    inform("Could not start the G2 display. Connect your glasses and reopen Even Dot.");
    return;
  }

  // An upgrade can reuse a legacy token only after the user types the
  // exact original server and explicitly chooses to use it.
  server.addEventListener("input", () => {
    token.value = "";
    token.setCustomValidity("");
    token.removeAttribute("aria-invalid");
    server.setCustomValidity("");
    legacy = undefined;
    reuse.hidden = true;
  });
  server.addEventListener("change", async () => {
    const raw = server.value;
    let base: string;
    try { base = serverAddress(raw, allowed); } catch { return; }
    if (base !== new URL(base).origin) return;
    const existing = await host.getLocalStorage("even-dot.token." + base).catch(() => "");
    if (raw === server.value && !token.value && validToken(existing) && !busy && !session) {
      legacy = { server: base, token: existing };
      reuse.hidden = false;
    }
  });
  reuse.addEventListener("click", () => {
    if (legacy && !reuse.hidden) void connect(legacy);
  });
  pair.addEventListener("submit", event => {
    event.preventDefault();
    let base: string;
    try { base = serverAddress(server.value, allowed); }
    catch (error) {
      server.setCustomValidity((error as Error).message);
      server.reportValidity();
      return;
    }
    const value = token.value.trim();
    if (!validToken(value)) {
      token.setAttribute("aria-invalid", "true");
      token.setCustomValidity("Use the 32–128 character Even connection token from your server.");
      token.reportValidity();
      return;
    }
    void connect({ server: base, token: value });
  });
  token.addEventListener("input", () => {
    reuse.hidden = !!token.value || !legacy;
    token.setCustomValidity("");
    token.setAttribute("aria-invalid", "false");
  });
  retry.addEventListener("click", () => { if (saved) void connect(saved); });
  forget.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    session?.handle("exit");
    session = undefined;
    server.value = token.value = question.value = "";
    addressLabel.textContent = "";
    reuse.hidden = true;
    legacy = undefined;
    const cleared = await host.setLocalStorage(key, "").catch(() => false);
    saved = undefined;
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

  saved = readPairing(await host.getLocalStorage(key).catch(() => ""), allowed);
  if (saved) await connect(saved);
  else {
    inform("Pair your glasses to ask Dot by voice.");
    unpaired();
  }
}

void main().catch(() => inform("Could not start Even Dot. Reopen it in Even App."));
