import {
  AudioInputSource, CreateStartUpPageContainer, OsEventTypeList as Event, RebuildPageContainer,
  StartUpPageCreateResult, TextContainerProperty, TextContainerUpgrade,
  type EvenAppBridge, type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import { measureTextWrap, pxTruncate } from "@evenrealities/pretext";

export interface Frame {
  title: string;
  body: string;
  hint: string;
}

export type Gesture = "tap" | "back" | "up" | "down" | "hold" | "release" | "resume" | "pause" | "exit";

export function gesture(event: EvenHubEvent): Gesture | undefined {
  const text = event.textEvent;
  if (text && ((text.containerID != null && text.containerID !== 2) ||
      (text.containerName && text.containerName !== "body"))) return;
  // Hosts omit protobuf zero values. Only a real system event can default
  // to a click. PCM packets, IMU reports and empty events must never send.
  const type = event.sysEvent && !event.sysEvent.imuData
    ? event.sysEvent.eventType ?? Event.CLICK_EVENT : text?.eventType;
  switch (type) {
    case Event.CLICK_EVENT: return "tap";
    case Event.DOUBLE_CLICK_EVENT: return "back";
    case Event.SCROLL_TOP_EVENT: return "up";
    case Event.SCROLL_BOTTOM_EVENT: return "down";
    case Event.LONG_PRESS_EVENT: return "hold";
    case Event.LONG_PRESS_RELEASE_EVENT: return "release";
    case Event.FOREGROUND_ENTER_EVENT: return "resume";
    case Event.FOREGROUND_EXIT_EVENT: return "pause";
    case Event.SYSTEM_EXIT_EVENT:
    case Event.ABNORMAL_EXIT_EVENT: return "exit";
  }
}

const encoder = new TextEncoder();
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null;

// The body fits seven 27px lines. Leave a little room for firmware font
// differences and keep each update below the startup/rebuild byte budget.
export function pages(text: string): string[] {
  const plain = text.replace(/\r\n?/g, "\n").replace(/\t/g, "  ").replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "").trim();
  const chars = segmenter ? Array.from(segmenter.segment(plain), s => s.segment) : Array.from(plain);
  const result: string[] = [];
  let start = 0;
  while (start < chars.length) {
    let low = start;
    let high = Math.min(chars.length, start + 900);
    while (low < high) {
      const end = Math.ceil((low + high) / 2);
      const candidate = chars.slice(start, end).join("");
      if (encoder.encode(candidate).length <= 900 && measureTextWrap(candidate, 536).height <= 189) low = end;
      else high = end - 1;
    }
    if (low === start) {
      // One pathological combining sequence can exceed the entire container.
      result.push("�");
      start++;
      continue;
    }
    if (low < chars.length && !/\s/.test(chars[low])) {
      const limit = Math.max(start, low - 48);
      for (let i = low - 1; i > limit; i--) {
        if (/\s/.test(chars[i])) { low = i; break; }
      }
    }
    const page = chars.slice(start, low).join("").trim();
    if (page) result.push(page);
    start = low;
    while (start < chars.length && /^\s+$/.test(chars[start])) start++;
  }
  return result.length ? result : ["No text in this reply."];
}

function layout(frame: Frame) {
  const row = (id: number, name: keyof Frame, y: number, height: number, brightness: number) =>
    new TextContainerProperty({
      containerID: id, containerName: name, xPosition: 12, yPosition: y, width: 552, height,
      isEventCapture: name === "body" ? 1 : 0, paddingLength: 0, borderWidth: 0, textColor: brightness,
      content: name === "body" ? frame.body : pxTruncate(frame[name], 544),
    });
  return {
    containerTotalNum: 3,
    textObject: [row(1, "title", 5, 32, 3), row(2, "body", 44, 198, 4), row(3, "hint", 250, 32, 3)],
  };
}

export interface Glasses {
  show(frame: Frame, force?: boolean): Promise<boolean>;
  microphone(on: boolean): Promise<boolean>;
  exit(): Promise<boolean>;
}

export function display(bridge: EvenAppBridge): Glasses {
  let drawn: ReturnType<typeof layout> | undefined;
  let started = false;
  let revision = 0;
  let pending = Promise.resolve(true);

  async function draw(frame: Frame, force: boolean) {
    const next = layout(frame);
    if (!started) {
      const status = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(next));
      if (status !== StartUpPageCreateResult.success) return false;
      started = true;
    } else {
      let rebuild = force || !drawn;
      for (const [i, row] of next.textObject.entries()) {
        if (rebuild) break;
        if (row.content === drawn?.textObject[i].content) continue;
        const { containerID, containerName, content } = row;
        const ok = await bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID, containerName, content }));
        if (!ok) rebuild = true;
      }
      if (rebuild && !await bridge.rebuildPageContainer(new RebuildPageContainer(next))) {
        drawn = undefined;
        return false;
      }
    }
    drawn = next;
    return true;
  }

  return {
    show(frame, force = false) {
      // Serialize BLE calls and discard superseded frames before dispatch.
      const ticket = ++revision;
      pending = pending.then(() => ticket === revision && draw(frame, force))
        .catch(() => { drawn = undefined; return false; });
      return pending;
    },
    async microphone(on) {
      if (on) return bridge.audioControl(true, AudioInputSource.Glasses);
      if (await bridge.audioControl(false)) return true;
      // Simulator 0.9.5 reports the resulting off state as false. Allow
      // one trailing frame, then check that the stream actually ceased.
      await new Promise(resolve => setTimeout(resolve, 120));
      let flowing = false;
      const unsubscribe = bridge.onEvenHubEvent(event => {
        if (event.audioEvent?.source === AudioInputSource.Glasses) flowing = true;
      });
      try {
        await new Promise(resolve => setTimeout(resolve, 350));
        return !flowing;
      } finally {
        unsubscribe();
      }
    },
    exit: () => bridge.shutDownPageContainer(1),
  };
}
