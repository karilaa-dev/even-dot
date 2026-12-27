import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AudioEvent, AudioInputSource, OsEventTypeList as Event, StartUpPageCreateResult, Sys_ItemEvent,
  Text_ItemEvent, type CreateStartUpPageContainer, type EvenAppBridge, type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import { measureTextWrap } from "@evenrealities/pretext";
import { display, gesture, pages, type Frame } from "../src/display.ts";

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

test("prompts have one input target and use incremental updates with rebuild recovery", async () => {
  const updates: string[] = [];
  const builds: string[] = [];
  let initial: CreateStartUpPageContainer | undefined;
  const bridge: Partial<EvenAppBridge> = {
    async createStartUpPageContainer(page) {
      initial = page;
      return StartUpPageCreateResult.success;
    },
    async textContainerUpgrade(row) {
      const content = row.content?.trim() ?? "";
      updates.push(content);
      return content !== "rebuild";
    },
    async rebuildPageContainer(page) {
      builds.push(page.textObject?.[1].content?.trim() ?? "");
      return true;
    },
    async shutDownPageContainer(mode) { assert.equal(mode, 1); return true; },
  };
  const glasses = display(bridge as EvenAppBridge);
  const frame = { status: "Ready", body: "Tap or hold to talk", hint: "Swipe down for the latest reply" };
  assert.ok(await glasses.show(frame));
  assert.deepEqual(initial?.textObject?.map(c => [c.containerName, c.isEventCapture]), [
    ["title", 0], ["body", 1], ["hint", 0],
  ]);
  assert.equal(initial?.containerTotalNum, 3);
  assert.equal(initial?.imageObject?.length ?? 0, 0);
  assert.equal(initial?.listObject?.length ?? 0, 0);
  assert.match(initial!.textObject![0].content!, /^Even Dot +Ready$/);
  assert.match(initial!.textObject![1].content!, /^ +Tap or hold to talk$/);
  const superseded = glasses.show({ ...frame, body: "old" });
  assert.ok(await glasses.show({ ...frame, body: "next" }));
  assert.equal(await superseded, false);
  assert.ok(await glasses.show({ ...frame, body: "rebuild" }));
  assert.ok(await glasses.show(frame, true));
  assert.deepEqual(updates, ["next", "rebuild"]);
  assert.deepEqual(builds, ["rebuild", frame.body]);
  assert.ok(await glasses.exit());
});

test("only messages have dividers and a speaker, with room for seven lines between the rules", async () => {
  const builds: NonNullable<CreateStartUpPageContainer["textObject"]>[] = [];
  const updates: string[] = [];
  const bridge: Partial<EvenAppBridge> = {
    async createStartUpPageContainer(page) {
      builds.push(page.textObject!);
      return StartUpPageCreateResult.success;
    },
    async rebuildPageContainer(page) {
      builds.push(page.textObject!);
      return true;
    },
    async textContainerUpgrade(row) {
      updates.push(row.containerName!);
      return true;
    },
  };
  const glasses = display(bridge as EvenAppBridge);
  const prompt = { body: "Listening…", status: "1 / 30 s", hint: "Tap to review" };
  await glasses.show(prompt);
  await glasses.show({ ...prompt, status: "2 / 30 s" });
  assert.deepEqual(updates.splice(0), ["title"]);

  const question: Frame = { speaker: "YOU", body: "Send this?", status: "Review", hint: "Tap to send" };
  await glasses.show(question);
  assert.match(builds[1][0].content!, /^YOU +Review$/);
  await glasses.show({ ...question, status: "5 s", hint: "Waiting for Dot…" });
  assert.deepEqual(updates.splice(0), ["title", "hint"]);
  const answer: Frame = {
    speaker: "DOT", status: "2 / 3   ·   Updated",
    body: "One\nTwo\nThree\nFour\nFive\nSix\nSeven", hint: "Swipe for more",
  };
  await glasses.show(answer);
  assert.deepEqual(updates, ["title", "body", "hint"]);
  assert.equal(builds.length, 2);
  await glasses.show(answer, true);
  const rows = builds[2];
  const [title, body, hint, top, bottom] = rows;
  assert.match(title.content!, /^DOT +2 \/ 3 +· +Updated$/);
  assert.equal(body.content, answer.body);
  assert.equal(body.textColor, 4);
  assert.ok(title.textColor! < body.textColor && hint.textColor! < body.textColor);
  assert.equal(top.borderWidth, 1);
  assert.equal(bottom.borderWidth, 1);
  assert.deepEqual(rows.filter(row => row.isEventCapture).map(row => row.containerName), ["body"]);
  for (const row of [title, body, hint]) {
    assert.ok(measureTextWrap(row.content!, row.width!).height <= row.height!);
  }
  let edge = 0;
  for (const row of [title, top, body, bottom, hint]) {
    assert.ok(row.yPosition! >= edge);
    assert.ok(row.xPosition! + row.width! <= 576);
    edge = row.yPosition! + row.height!;
  }
  assert.ok(edge <= 288);
  await glasses.show(prompt);
  assert.equal(builds[3].length, 3);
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
