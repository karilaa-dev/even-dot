import {CHECK_REPLIES, type FollowState} from "../shared/channels"
import {askDot, BridgeError, type Batch, type Connection} from "./bridge"

// The bridge keeps a receipt for ten minutes after the first answer. Poll
// quickly during a burst, then back off while the conversation stays quiet.
export const FOLLOW_MS = 10 * 60_000

export function followReplies(
  connection: Connection,
  turn: string,
  canRead: () => boolean,
  receive: (batch: Batch) => void,
  status?: (state: FollowState) => void,
  until = Date.now() + FOLLOW_MS,
  initialDelay = 2000,
) {
  let stopped = false
  let paused = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let indicator: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<Batch | null> | undefined
  let lastMessage = Date.now()
  let failures = 0

  function finish() {
    stopped = true
    status?.("off")
  }

  function schedule(delay: number) {
    clearTimeout(timer)
    if (stopped || paused || pending) return
    const left = until - Date.now()
    if (left <= 0) return finish()
    status?.(failures ? "retrying" : "watching")
    timer = setTimeout(read, Math.min(delay, left))
  }

  async function read() {
    if (stopped || paused || pending) return
    if (Date.now() >= until) return finish()
    if (!canRead()) return schedule(1000)
    indicator = setTimeout(() => status?.("checking"), 700)
    // Never retry a question. Only this read, scoped to its original receipt,
    // can be repeated. Treat lost access or a mismatched receipt as final.
    let retry = false
    pending = askDot(connection, CHECK_REPLIES, turn).catch(reason => {
      retry = reason instanceof BridgeError && reason.transient
      return null
    })
    const batch = await pending
    clearTimeout(indicator)
    pending = undefined
    if (stopped) return
    if (retry) return schedule(Math.min(30_000, 2000 * 2 ** failures++))
    if (!batch || batch.turn !== turn) return finish()
    failures = 0
    if (batch.messages.length) {
      lastMessage = Date.now()
      receive(batch)
    }
    const quiet = Date.now() - lastMessage
    schedule(quiet < 45_000 ? 2000 : quiet < 120_000 ? 8000 : 30_000)
  }

  // A manual check can take over a running read. New questions wait for it
  // to release the bridge and keep its result in the previous exchange.
  function stop() {
    stopped = true
    clearTimeout(timer)
    clearTimeout(indicator)
    return pending
  }
  schedule(initialDelay)
  return Object.assign(stop, {
    pause() {
      paused = true
      clearTimeout(timer)
      clearTimeout(indicator)
    },
    resume() {
      paused = false
      schedule(0)
    },
  })
}
