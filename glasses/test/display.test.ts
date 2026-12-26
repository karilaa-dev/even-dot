import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AudioEvent, AudioInputSource, OsEventTypeList as Event, StartUpPageCreateResult, Sys_ItemEvent,
  Text_ItemEvent, type CreateStartUpPageContainer, type EvenAppBridge, type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import { measureTextWrap } from "@evenrealities/pretext";
import { display, gesture, pages } from "../src/display.ts";

test("only genuine system events can default to a tap", () => {
  assert.equal(gesture({ sysEvent: new Sys_ItemEvent() }), "tap");
  for (const [eventType, expected] of [
    [Event.CLICK_EVENT, "tap"], [Event.DOUBLE_CLICK_EVENT, "back"],
    [Event.LONG_PRESS_EVENT, "hold"], [Event.LONG_PRESS_RELEASE_EVENT, "release"],
    [Event.FOREGROUND_EXIT_EVENT, "pause"], [Event.FOREGROUND_ENTER_EVENT, "resume"],
    [Event.SYSTEM_EXIT_EVENT, "exit"], [Event.ABNORMAL_EXIT_EVENT, "exit"],
  ] as const) assert.equal(gesture({ sysEvent: new Sys_ItemEvent({ eventType }) }), expected);
  const scroll = (containerID: number, eventType?: Event) =>
    gesture({ textEvent: new Text_ItemEvent({ containerID, eventType }) });
  assert.equal(scroll(2, Event.SCROLL_TOP_EVENT), "up");
  assert.equal(scroll(2, Event.SCROLL_BOTTOM_EVENT), "down");
  assert.equal(scroll(1, Event.SCROLL_TOP_EVENT), undefined);
  assert.equal(scroll(2), undefined);
  assert.equal(gesture({}), undefined);
  assert.equal(gesture({ audioEvent: new AudioEvent({ audioPcm: new Uint8Array(64) }) }), undefined);
});

test("long replies fit seven measured lines and keep Unicode graphemes intact", () => {
  for (const text of [
    "The café opens at eight. ".repeat(80), "你好世界".repeat(160), "x".repeat(3000),
    "e\u0301👋🏽".repeat(600), "Line one\r\nLine two\n\n".repeat(50),
  ]) {
    const parts = pages(text);
    assert.ok(parts.length > 1);
    assert.equal(parts.join("").replace(/\s/g, ""), text.replace(/\s/g, ""));
    for (const part of parts) {
      assert.ok(measureTextWrap(part, 536).height <= 189);
      assert.ok(Buffer.byteLength(part) <= 900);
      assert.doesNotMatch(part, /^[\p{Mark}\p{Emoji_Modifier}]/u);
      assert.equal(part, Buffer.from(part).toString());
    }
  }
  assert.deepEqual(pages(" Heading\r\n\ttext\0 "), ["Heading\n  text"]);
  assert.deepEqual(pages("  "), ["No text in this reply."]);
});

test("the G2 uses three text regions, one input target and incremental updates with rebuild recovery", async () => {
  const updates: string[] = [];
  const builds: string[] = [];
  let initial: CreateStartUpPageContainer | undefined;
  const bridge: Partial<EvenAppBridge> = {
    async createStartUpPageContainer(page) {
      initial = page;
      return StartUpPageCreateResult.success;
    },
    async textContainerUpgrade(row) {
      updates.push(row.content ?? "");
      return row.content !== "rebuild";
    },
    async rebuildPageContainer(page) {
      builds.push(page.textObject?.[1].content ?? "");
      return true;
    },
    async shutDownPageContainer(mode) { assert.equal(mode, 1); return true; },
  };
  const glasses = display(bridge as EvenAppBridge);
  const frame = { title: "Dot", body: "Ready", hint: "Tap" };
  assert.ok(await glasses.show(frame));
  assert.deepEqual(initial?.textObject?.map(c => [c.containerName, c.isEventCapture]), [
    ["title", 0], ["body", 1], ["hint", 0],
  ]);
  assert.equal(initial?.containerTotalNum, 3);
  assert.equal(initial?.imageObject?.length ?? 0, 0);
  assert.equal(initial?.listObject?.length ?? 0, 0);
  const superseded = glasses.show({ ...frame, body: "old" });
  assert.ok(await glasses.show({ ...frame, body: "next" }));
  assert.equal(await superseded, false);
  assert.ok(await glasses.show({ ...frame, body: "rebuild" }));
  assert.ok(await glasses.show(frame, true));
  assert.deepEqual(updates, ["next", "rebuild"]);
  assert.deepEqual(builds, ["rebuild", "Ready"]);
  assert.ok(await glasses.exit());
});

test("the mic uses G2 only and checks for continuing audio after an ambiguous stop", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let listen: ((event: EvenHubEvent) => void) | undefined;
  const bridge: Partial<EvenAppBridge> = {
    async audioControl(on, source) {
      assert.equal(source, on ? AudioInputSource.Glasses : undefined);
      return on;
    },
    onEvenHubEvent(callback) {
      listen = callback;
      return () => { listen = undefined; };
    },
  };
  const glasses = display(bridge as EvenAppBridge);
  for (const flowing of [true, false]) {
    assert.ok(await glasses.microphone(true));
    const result = glasses.microphone(false);
    await Promise.resolve();
    t.mock.timers.tick(120);
    await Promise.resolve();
    if (flowing) listen?.({ audioEvent: new AudioEvent({ audioPcm: new Uint8Array(3200) }) });
    t.mock.timers.tick(350);
    assert.equal(await result, !flowing);
    assert.equal(listen, undefined);
  }
});
