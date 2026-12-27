/// <reference lib="es2024.promise" />
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { AudioInputSource, evenHubEventFromJson } from "@evenrealities/even_hub_sdk";
import { BridgeError, type Answer, type Bridge } from "../src/api.ts";
import { type Frame, type Glasses } from "../src/display.ts";
import { Session } from "../src/session.ts";
import { Clip, seconds } from "../src/voice.ts";

const speech = () => new Uint8Array(16_000).fill(1);
const settle = () => setImmediate();

function setup(t: TestContext, voice = true) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
  const frames: Frame[] = [], mics: boolean[] = [], warnings: string[] = [];
  const sends: Answer[] = [], checks: (string | undefined)[] = [], clips: Uint8Array[] = [];
  let exits = 0;
  const glasses: Glasses = {
    async show(frame) { frames.push(frame); return true; },
    async microphone(on) { mics.push(on); return true; },
    async exit() { exits++; return true; },
  };
  const api: Bridge = {
    async connect() { return voice; },
    async ask(text, turn) { sends.push({ text, turn }); return "First answer."; },
    async transcribe(pcm) { clips.push(pcm.slice()); return "Is the trail open?"; },
    async replies(turn) {
      checks.push(turn);
      return { turn: turn ?? "b".repeat(64), text: "Updated answer." };
    },
  };
  const session = new Session(api, glasses, voice, warning => warnings.push(warning));
  t.after(() => session.handle("exit"));
  return { api, glasses, session, mics, warnings, sends, clips, checks, frame: () => frames.at(-1)!, exits: () => exits };
}

test("hold, release, read the transcript and tap once to send, even on repeated input", async t => {
  const { session, mics, sends, clips, checks, frame } = setup(t);
  assert.deepEqual(frame(), { status: "Ready", body: "Tap or hold to talk", hint: "Swipe down for the latest reply" });
  session.handle("hold");
  const bytes = speech();
  session.audio(bytes);
  bytes.fill(0);
  await settle();
  assert.deepEqual(frame(), { status: "0 / 30 s", body: "Listening…", hint: "Release to review" });
  session.handle("release");
  assert.deepEqual(frame(), { body: "Transcribing…" });
  session.handle("tap");
  await settle();
  assert.deepEqual(mics, [true, false]);
  assert.deepEqual(clips, [speech()]);
  assert.equal(frame().speaker, "YOU");
  assert.equal(frame().status, "Review");
  assert.equal(frame().hint, "Tap to send   ·   Double-tap to discard");
  assert.equal(frame().body, "Is the trail open?");
  assert.equal(sends.length, 0);
  session.handle("tap");
  session.handle("tap");
  assert.equal(frame().speaker, "YOU");
  assert.equal(frame().hint, "Waiting for Dot…");
  await settle();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].text, "Is the trail open?");
  assert.equal(frame().body, "First answer.");
  assert.equal(frame().speaker, "DOT");
  assert.equal(frame().hint, "Tap to reply");
  t.mock.timers.tick(2_000);
  await settle();
  assert.equal(frame().body, "Updated answer.");
  assert.equal(frame().speaker, "DOT");
  assert.equal(frame().status, "Updated");
  assert.deepEqual(checks, [sends[0].turn]);
  session.handle("tap");
  await settle();
  session.handle("back");
  await settle();
  assert.equal(frame().body, "Updated answer.");
  assert.deepEqual(mics, [true, false, true, false]);
});

test("tap recording ignores release, bounds the audio and returns to home on discard", async t => {
  const { session, clips, mics, sends, frame, exits } = setup(t);
  session.handle("tap");
  await settle();
  session.handle("release");
  session.audio(new Uint8Array(2_000_000).fill(1));
  session.audio(speech());
  await settle();
  assert.equal(clips[0].length, seconds * 32_000);
  assert.deepEqual(mics, [true, false]);
  session.handle("back");
  assert.equal(frame().status, "Ready");
  assert.equal(sends.length, 0);
  session.handle("back");
  assert.equal(exits(), 1);
});

test("the wall-clock limit closes a stalled mic, and short or silent clips stay local", async t => {
  const { session, clips, sends, frame, mics } = setup(t);
  for (const pcm of [new Uint8Array(16_000), speech().subarray(0, 15_998)]) {
    session.handle("tap");
    await settle();
    session.audio(pcm);
    t.mock.timers.tick(seconds * 1000);
    await settle();
    assert.match(frame().body, /No speech/);
    session.handle("tap");
  }
  assert.deepEqual(mics, [true, false, true, false]);
  assert.equal(clips.length + sends.length, 0);
});

test("pausing while permission is pending closes late audio and ignores events until resumed", async t => {
  const { session, glasses, mics, frame, clips } = setup(t);
  const permission = Promise.withResolvers<boolean>();
  glasses.microphone = async on => { mics.push(on); return on ? permission.promise : true; };
  session.handle("hold");
  session.handle("pause");
  session.audio(speech());
  session.handle("tap");
  permission.resolve(true);
  await settle();
  assert.deepEqual(mics, [true, false]);
  session.handle("resume");
  assert.equal(frame().status, "Ready");
  assert.equal(clips.length, 0);
});

test("a quick press and release while another recording closes cannot reopen the mic", async t => {
  const { session, glasses, mics, frame } = setup(t);
  const closing = Promise.withResolvers<boolean>();
  glasses.microphone = async on => { mics.push(on); return on || closing.promise; };
  session.handle("tap");
  await settle();
  session.handle("back");
  session.handle("hold");
  session.handle("release");
  closing.resolve(true);
  await settle();
  assert.equal(mics.filter(Boolean).length, 1);
  assert.match(frame().body, /Mic not ready/);
});

test("a stalled permission prompt does not keep the capture screen open forever", async t => {
  const { session, glasses, frame, clips, mics } = setup(t);
  const permission = Promise.withResolvers<boolean>();
  glasses.microphone = async on => { mics.push(on); return on ? permission.promise : true; };
  session.handle("tap");
  session.audio(speech());
  t.mock.timers.tick(15_000);
  assert.match(frame().body, /did not open/);
  permission.resolve(true);
  await settle();
  assert.deepEqual(mics, [true, false]);
  assert.equal(clips.length, 0);
});

test("cancelling transcription aborts the upload and ignores a late transcript", async t => {
  const { session, api, sends, frame } = setup(t);
  const result = Promise.withResolvers<string>();
  let signal: AbortSignal | undefined;
  api.transcribe = async (_, cancel) => { signal = cancel; return result.promise; };
  session.handle("tap");
  await settle();
  session.audio(speech());
  session.handle("tap");
  await settle();
  session.handle("back");
  assert.equal(signal?.aborted, true);
  result.resolve("This was cancelled.");
  await settle();
  assert.equal(frame().status, "Ready");
  assert.equal(sends.length, 0);
});

test("refused or unclosed microphones never upload or ask", async t => {
  const { session, glasses, frame, clips, sends, warnings } = setup(t);
  glasses.microphone = async on => !on;
  session.handle("tap");
  await settle();
  assert.match(frame().body, /unavailable/);
  session.handle("back");
  glasses.microphone = async on => on;
  session.handle("hold");
  await settle();
  session.audio(speech());
  session.handle("release");
  await settle();
  assert.match(frame().body, /did not close/);
  assert.equal(warnings.length, 1);
  assert.equal(clips.length + sends.length, 0);
});

test("failed or superseded display updates cannot authorize sending", async t => {
  const { session, glasses, sends, warnings, mics } = setup(t);
  const first = Promise.withResolvers<boolean>();
  let calls = 0;
  glasses.show = async () => ++calls === 1 ? first.promise : false;
  assert.ok(session.type("A long question ".repeat(50)));
  session.handle("down");
  first.resolve(true);
  await settle();
  session.handle("tap");
  await settle();
  assert.equal(sends.length, 0);
  assert.equal(warnings.length, 1);
  session.handle("back");
  session.handle("hold");
  await settle();
  assert.deepEqual(mics, [true, false]);
});

test("late edits keep the reader on its page, stop while paused and expire after ten minutes", async t => {
  const { api, session, frame, checks, sends } = setup(t);
  const long = "Take the left fork at the bridge. ".repeat(35);
  api.ask = async (text, turn) => { sends.push({ text, turn }); return long; };
  api.replies = async turn => { checks.push(turn); return { turn: turn!, text: long + "Open." }; };
  session.type("How do I get there?");
  await settle();
  session.handle("tap");
  await settle();
  session.handle("down");
  const second = frame().body;
  t.mock.timers.tick(2_000);
  await settle();
  assert.match(frame().status!, /2 \/ .*Updated/);
  assert.equal(frame().body, second);
  session.handle("pause");
  t.mock.timers.tick(30_000);
  await settle();
  assert.equal(checks.length, 1);
  session.handle("resume");
  await settle();
  assert.deepEqual(checks, [sends[0].turn, sends[0].turn]);
  t.mock.timers.tick(600_000);
  await settle();
  assert.equal(checks.length, 2);
  session.handle("up");
  assert.match(frame().status!, /1 \//);
  assert.equal(frame().hint, "Swipe for more");
});

test("a lost POST can only check its own turn, without retrying the send", async t => {
  const { api, session, frame, checks, sends } = setup(t);
  api.ask = async (text, turn) => { sends.push({ text, turn }); throw new BridgeError(502, "lost"); };
  session.type("What time is it?");
  await settle();
  session.handle("tap");
  await settle();
  assert.match(frame().body, /uncertain/);
  assert.equal(frame().speaker, undefined);
  session.handle("tap");
  await settle();
  assert.equal(sends.length, 1);
  assert.deepEqual(checks, [sends[0].turn]);
  assert.equal(frame().body, "Updated answer.");
});

test("dismissed checks finish before a new POST and cannot replace its reply", async t => {
  const { api, session, frame, sends } = setup(t);
  const pending = Promise.withResolvers<Answer | null>();
  api.replies = () => pending.promise;
  session.handle("down");
  await settle();
  session.handle("back");
  session.type("Next question");
  await settle();
  session.handle("tap");
  await settle();
  assert.equal(sends.length, 0);
  pending.resolve({ turn: "a".repeat(64), text: "Stale" });
  await settle();
  assert.equal(sends.length, 1);
  assert.equal(frame().body, "First answer.");
});

test("voice-disabled sessions and the reserved check command are read-only until confirmed", async t => {
  const { session, frame, mics, sends, checks } = setup(t, false);
  session.handle("tap");
  assert.match(frame().body, /Type a question/);
  assert.ok(session.type("Check Dot replies."));
  await settle();
  session.handle("down");
  await settle();
  assert.deepEqual(checks, [undefined, "b".repeat(64)]);
  assert.equal(mics.length + sends.length, 0);
});

test("clearing a recording wipes the underlying PCM buffer", async t => {
  const { glasses } = setup(t);
  const clip = new Clip(glasses, false);
  clip.add(speech());
  const samples = clip.samples()!;
  await clip.close();
  clip.clear();
  assert.equal(clip.samples(), null);
  assert.ok(samples.every(value => value === 0));
});

test("the official SDK event decoder and recording buffer preserve every PCM byte", async t => {
  const { session, clips } = setup(t);
  const pcm = Uint8Array.from({ length: 32_000 }, (_, i) => i % 256);
  session.handle("hold");
  await settle();
  for (let i = 0; i < pcm.length; i += 3200) {
    const event = evenHubEventFromJson({
      type: "audioEvent", jsonData: { audioPcm: [...pcm.subarray(i, i + 3200)] },
    });
    assert.equal(event.audioEvent?.source, AudioInputSource.Glasses);
    session.audio(event.audioEvent.audioPcm);
  }
  session.handle("release");
  await settle();
  assert.deepEqual(clips, [pcm]);
});
