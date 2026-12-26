import type { Glasses } from "./display.ts";

export const seconds = 30;
const bytesPerSecond = 32_000;

// Keep a single bounded, in-memory clip. The SDK can deliver frames before
// its microphone-open promise resolves, or reuse buffers between callbacks.
export class Clip {
  readonly held: boolean;
  readonly opened: Promise<boolean>;
  private readonly glasses: Glasses;
  private readonly data = new Uint8Array(seconds * bytesPerSecond);
  private used = 0;
  private closing?: Promise<boolean>;

  constructor(glasses: Glasses, held: boolean, previous?: Promise<boolean>) {
    this.glasses = glasses;
    this.held = held;
    this.opened = this.open(previous);
  }

  private async open(previous?: Promise<boolean>) {
    // Register this clip before waiting, so a quick release or cancellation
    // while the last capture drains cannot leave a new recording running.
    if (previous && (!await previous || this.closing)) return false;
    return this.glasses.microphone(true).catch(() => false);
  }

  add(bytes: Uint8Array) {
    if (this.closing) return false;
    const part = bytes.subarray(0, this.data.length - this.used);
    this.data.set(part, this.used);
    this.used += part.byteLength;
    return this.used === this.data.length;
  }

  close(): Promise<boolean> {
    // If the user cancels during a permission prompt, also close after
    // the late permission result. Don't leave a live mic behind.
    return this.closing ??= this.opened.then(async () => {
      if (await this.glasses.microphone(false).catch(() => false)) return true;
      return this.glasses.microphone(false).catch(() => false);
    });
  }

  samples() {
    const length = this.used - this.used % 2;
    if (length < bytesPerSecond / 2) return null;
    // Ignore empty/silent streams, which can otherwise yield made-up words.
    const samples = new DataView(this.data.buffer, 0, length);
    for (let i = 0; i < length; i += 2) {
      if (Math.abs(samples.getInt16(i, true)) >= 64) return this.data.subarray(0, length);
    }
    return null;
  }

  clear() {
    this.data.fill(0, 0, this.used);
    this.used = 0;
  }
}
