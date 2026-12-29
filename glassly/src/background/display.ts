import {LatestRenderScheduler, type MiniappSession} from "@glassly/miniapp/background"
import type {Exchange, FollowState} from "../shared/channels"
import {cards, withCapture, type Status, type View} from "./cards"
import {readingTime, type Conversation} from "./pages"
import {stripCards, type Strip} from "./strip"

const VISIBLE_MS = 45000
const EXIT_MS = 170

export function glassesDisplay(session: MiniappSession, agent: () => string) {
  let view: View | undefined
  let layout: ReturnType<typeof cards> | undefined
  let overlay: View | undefined
  let popup: ReturnType<typeof cards> | undefined
  let index = 0
  let tick = 0
  let held = false
  let started = 0
  let exiting = false
  let follow: FollowState = "off"
  let responding = false
  let feedback = ""
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let pulse: ReturnType<typeof setInterval> | undefined
  let strip: Strip | undefined
  let denied = false
  let blocked = false
  let disposed = false
  let mainVisible = false
  // A blocked wake needs a main render, a strip request and a strip render.
  // Don't put two frame delays between those steps before the mic appears.
  const renderer = new LatestRenderScheduler(() => overlay?.kind === "listening" && !strip ? 0 : 80)

  const handlesInput = () => !!(view || overlay) && !exiting && !blocked && !session.paused

  function releaseStrip() {
    const active = strip
    strip = undefined
    if (active) void active.release()
  }

  function refresh() {
    if ((!view && !overlay) || exiting || disposed) return
    const anchor = view?.kind === "asking" && !hasMore() ? undefined : layout?.pages[index]?.sections[0]
    reflow(anchor?.message, anchor?.part, anchor?.exchange)
    if (view?.kind === "replies") advance()
  }

  function draw(direction = 1) {
    renderer.request(async () => {
      const caps = session.capabilities
      if (disposed || session.paused || !caps?.display) return
      if (!view && !overlay && !mainVisible) return
      // Glassly broadcasts phone visibility to all apps. Only a blocked
      // main render tells us we need a strip instead of the normal popup.
      if (blocked && !strip && !denied && caps.display.animation && (view || overlay)) {
        const result = await session.display.requestSurface({
          id: "evendot", edge: "bottom", size: Math.min(94, Math.floor((caps.display.height ?? 288) / 3)),
          maxTextElements: 3, maxImageElements: 4,
        })
        if (disposed || session.paused || !blocked || (!view && !overlay)) {
          if (result.status === "granted") await result.surface.release()
          return
        }
        if (result.status === "granted" && result.surface.state?.visible && result.surface.state.maxTextElements) {
          strip = result.surface
          strip.onChange(({surface: state}) => {
            if (strip !== result.surface) return
            if (!state?.visible || !state.maxTextElements) {
              // Respect a replacement. Never compete for a shared edge.
              denied = true
              releaseStrip()
            }
            refresh()
          })
          held = false
          started = Date.now()
          refresh()
          return
        }
        denied = true
        if (result.status === "granted") await result.surface.release()
      }
      const base = layout?.draw(index, tick, direction, {held, follow, responding, feedback}) ?? []
      const elements = popup ? strip ? popup.draw(0, tick) : withCapture(caps, base, popup.draw(0, tick)) : base
      if (exiting) {
        for (const element of elements) {
          element.transition = {durationMs: EXIT_MS, easing: "ease-in", exit: {dy: 16}}
        }
      }
      if (strip) {
        await strip.render(elements)
      } else if (!blocked || !elements.length) {
        const result = await session.display.render(elements)
        if (disposed || session.paused) return
        mainVisible = !!elements.length && result?.status !== "blocked"
        if (elements.length && result?.status === "blocked" && (view || overlay) && !exiting) {
          blocked = true
          if (!denied && caps.display.animation) draw()
        }
      }
    })
  }

  function reset() {
    clearTimeout(timer)
    clearTimeout(feedbackTimer)
    clearInterval(pulse)
    feedback = ""
    view = layout = overlay = popup = undefined
    held = exiting = false
  }

  function clear() {
    reset()
    releaseStrip()
    denied = blocked = false
    draw()
  }

  // An explicit relaunch dismisses old replies without stopping the listener.
  function dismissPrevious() {
    if (!overlay && (view?.kind === "replies" || view?.kind === "notice" || view?.kind === "error")) clear()
  }

  function hide() {
    if (!view || exiting) return
    if (!session.capabilities?.display?.animation || session.paused) return clear()
    clearTimeout(timer)
    clearInterval(pulse)
    exiting = true
    draw()
    timer = setTimeout(clear, EXIT_MS + 50)
  }

  function hasMore() {
    return !!layout && index + 1 < layout.pages.length
  }

  function advance() {
    clearTimeout(timer)
    if (held || !layout || overlay || (view?.kind === "asking" && !hasMore())) return
    if (!hasMore()) {
      timer = setTimeout(hide, strip ? 9000 : VISIBLE_MS)
      return
    }
    const remaining = readingTime(layout.pages[index]) - (Date.now() - started)
    timer = setTimeout(() => move(1), Math.max(0, remaining))
  }

  function move(direction: number) {
    if (!layout || overlay || exiting || layout.pages.length < 2) return
    index = Math.max(0, Math.min(layout.pages.length - 1, index + direction))
    started = Date.now()
    draw(direction)
    advance()
  }

  function select() {
    if (exiting || overlay) return
    if (!hasMore() && !held) return hide()
    held = !held
    started = Date.now()
    draw()
    advance()
  }

  function render() {
    clearInterval(pulse)
    if ((popup ?? layout)?.pulse) pulse = setInterval(() => { tick++; draw() }, 360)
    draw()
  }

  function reflow(message?: number, part = 0, exchange?: number) {
    const caps = session.capabilities
    const deck = (v: View) => caps?.display ? strip?.state ?
      stripCards(caps, strip.state, v, agent()) : cards(caps, v, agent()) : undefined
    layout = view && deck(view)
    popup = overlay && deck(overlay)
    const page = layout?.pages.findIndex(p => p.sections.some(s =>
      s.exchange === exchange && s.message === message && s.part === part))
    index = page !== undefined && page >= 0 ? page : view?.kind === "asking" && layout ? layout.pages.length - 1 : 0
    render()
  }

  function show(kind: Status, text = "", duration = VISIBLE_MS, history?: Exchange[], queued?: number) {
    if (session.paused) return
    if (!strip) blocked = false
    reset()
    view = {kind, text, history, queued}
    reflow()
    if (duration) timer = setTimeout(hide, duration)
  }

  // Suspend only a visible chat. A wake from idle must not bring back a
  // dismissed conversation, even if the phone still has its history.
  function capture(text: string) {
    if (session.paused) return
    // Screen ownership may have changed since a previous denied request.
    const firstWords = overlay?.kind === "listening" && !!text
    if (!strip && (!overlay || (blocked && firstWords))) blocked = denied = false
    if (!overlay && ((view?.kind !== "replies" && view?.kind !== "asking" && view?.kind !== "checking") || exiting)) reset()
    clearTimeout(timer)
    overlay = {kind: text ? "transcribing" : "listening", text, docked: !!view}
    const caps = session.capabilities
    popup = caps?.display ? strip?.state ? stripCards(caps, strip.state, overlay, agent()) :
      cards(caps, overlay, agent()) : undefined
    render()
  }

  function cancelCapture() {
    if (!overlay) return
    if (!view) return clear()
    overlay = popup = undefined
    started = Date.now()
    render()
    if (view.kind === "replies") advance()
  }

  function replies(chat: Conversation, focus = chat.messages[0]?.index, append = false, keepCapture = false) {
    if (session.paused || !chat.messages.length) return
    // Main may have become available since the last blocked frame, especially
    // on stock firmware where there is no persistent shared display surface.
    if (!strip) blocked = false
    // Begin the newest delivery at its first line, unless the wearer has
    // explicitly paused automatic reading on an earlier page.
    const anchor = append && held && !exiting ? layout?.pages[index].sections[0] : undefined
    // Replace the conversation layer only. A reply can land between any
    // two live transcript updates, including the first and the final one.
    const mic = keepCapture ? overlay : undefined
    reset()
    if (mic && mic.kind !== "replies") overlay = {...mic, docked: true}
    held = !!anchor
    started = Date.now()
    view = {kind: "replies", ...chat}
    reflow(anchor?.message ?? focus, anchor?.part, anchor?.exchange)
    advance()
  }

  function check(chat: Conversation) {
    if (view?.kind !== "replies" || exiting) replies(chat, chat.messages.at(-1)?.index)
    else cancelCapture()
    clearTimeout(feedbackTimer)
    feedback = "Checking replies"
    draw()
  }

  function checked(current: boolean) {
    if (view?.kind !== "replies" || exiting) return
    feedback = current ? "No new replies yet" : "No recent question"
    draw()
    feedbackTimer = setTimeout(() => { feedback = ""; draw() }, 4000)
  }

  session.input.onSemantic(["menu_up", "menu_down"], ({kind}) => {
    if (handlesInput()) move(kind === "menu_down" ? 1 : -1)
  })
  session.onCapabilitiesChange(refresh)
  session.onPause(clear)
  session.onResume(() => draw())
  session.onBeforeDisconnect(() => {
    disposed = true
    releaseStrip()
    reset()
    renderer.dispose()
  })
  return {
    show, replies, capture, cancelCapture, check, checked, clear, dismissPrevious, select, handlesInput, refresh,
    responding(next: boolean) {
      responding = next
      if (view?.kind === "asking" && !exiting) draw()
    },
    follow(next: FollowState) {
      follow = next
      if (view?.kind === "replies" && !exiting) draw()
    },
  }
}
