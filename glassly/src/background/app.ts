import type {MiniappSession} from "@glassly/miniapp/background"
import {CHECK_REPLIES, type Channels, type DotMessage, type Exchange, type FollowState, type State} from "../shared/channels"
import {agentName, checkCommand, isNative, wakePhrase} from "../shared/phrase"
import {askDot, BridgeError, configure, errorMessage, isCheck, mergeMessages, verifyBridge, watchActivity, type Batch, type Connection} from "./bridge"
import {glassesDisplay} from "./display"
import {FOLLOW_MS, followReplies} from "./followups"
import {listen} from "./voice"
import {checkScribe} from "./scribe"

const SECRET = "bridge"

export function startEvenDot(session: MiniappSession<Channels>) {
  let connection: Connection | null = null
  const agent = () => connection?.name || connection?.detected || "Dot"
  const phrase = () => wakePhrase(connection?.phrase ?? "", agent(), session.wakeWord.isAvailable)
  const display = glassesDisplay(session, agent)
  let voice: ReturnType<typeof listen> | undefined
  let following: ReturnType<typeof followReplies> | undefined
  let stopActivity: ReturnType<typeof watchActivity>
  let responding = false
  let awaiting = false
  let feedStart: number | undefined
  let follow: FollowState = "off"
  let queue: State["queue"] = []
  let queuedId = 0
  let queuePaused = false
  let phase: "idle" | "starting" | "asking" | "checking" = "starting"
  let saving = false
  let closed = false
  let live: string | null = null
  let question = ""
  let id = 0
  let history: Exchange[] = []
  let turn: string | undefined
  let watchUntil = 0
  let messages: DotMessage[] = []
  let notice = ""
  let error = ""
  let voiceError = ""
  let lastVoiceAt = 0
  let lastVoice = ""
  let unread: number | undefined

  function visible({index, text, runs}: DotMessage): DotMessage {
    return {index, text, runs: runs?.map(({text, style, href}) => ({text, style, canOpen: !!href}))}
  }

  // Never serialize a saved token, link destination or turn handle onto the phone UI channel.
  function state(): State {
    const settings = connection && {
      url: connection.url, name: connection.name, phrase: connection.phrase, localOnly: connection.localOnly,
      scribe: connection.scribe,
    }
    return {
      phase: live === null ? phase : live ? "transcribing" : "listening",
      request: phase === "asking" || phase === "checking" ? phase : undefined,
      queue: queue.slice(), queuePaused, settings,
      agent: agent(), detected: connection?.detected ?? "", enabled: !!connection?.enabled, active: !!voice, saving,
      live: live ?? "", id, question, follow, awaiting, responding, notice, error: error || voiceError,
      messages: messages.map(visible),
      history: history.map(item => ({...item, messages: item.messages.map(visible)})),
      nativeAvailable: session.wakeWord.isAvailable, micAllowed: session.transcription.hasPermission,
      away: session.paused, hasDisplay: !!session.capabilities?.display,
    }
  }

  const publish = () => session.ui.send("state", state())
  const busy = () => phase === "starting" || phase === "asking" || phase === "checking" || saving
  const capturing = () => live !== null

  function stopVoice() {
    voice?.stop()
    voice = undefined
    voiceError = ""
    live = null
  }

  function preview(text: string | null) {
    live = text
    if (text === null) {
      if (unread !== undefined) display.replies({history, question, messages}, unread)
      else if (error) display.show("error", error)
      else if (notice && !messages.length) display.show("notice", notice, 5500)
      else display.cancelCapture()
      unread = undefined
      drain()
    } else {
      voiceError = ""
      display.capture(text)
    }
    publish()
  }

  function startVoice() {
    if (!connection?.enabled || session.paused || closed || voice || saving || phase === "starting") return
    voiceError = ""
    if (!session.transcription.hasPermission) {
      voiceError = "Allow microphone access for Even Dot in Glassly."
      return
    }
    if (isNative(phrase()) && !session.wakeWord.isAvailable) {
      voiceError = "Hey Glassly is unavailable on this phone. Choose a different wake phrase."
      return
    }
    const {url, localOnly, scribe, openRouterKey} = connection
    const activePhrase = phrase()
    voice = listen(session, {url, phrase: activePhrase, localOnly, scribe, openRouterKey}, preview, text => {
      live = null
      voiceError = ""
      // A bridge response can change the automatic phrase during dictation.
      if (activePhrase !== phrase()) {
        stopVoice()
        startVoice()
      }
      // Suppress a repeated final that arrives just after a fast answer.
      if (text === lastVoice && Date.now() - lastVoiceAt < 2500) {
        preview(null)
        return
      }
      lastVoiceAt = Date.now()
      lastVoice = text
      if (!submit(text)) preview(null)
    }, message => {
      voiceError = message
      display.show("error", message, 6500)
      publish()
    })
  }

  function stopFollowing() {
    const pending = following?.()
    following = undefined
    follow = "off"
    display.follow(follow)
    return pending
  }

  function endActivity() {
    awaiting = false
    stopActivity?.()
    stopActivity = undefined
    responding = false
    display.responding(false)
  }

  // An edit may arrive in a read that started before a subsequent send.
  // Update the original bubble wherever it now sits in this session.
  function applyEdits(batch: Batch) {
    const start = feedStart
    if (start === undefined || !batch.turn || !batch.messages.length) return batch
    const fresh = batch.messages.filter(message => {
      const owner = history.find(h => h.id >= start && h.messages.some(m => m.index === message.index))
      if (!owner) return true
      owner.messages = mergeMessages(owner.messages, {...batch, messages: [message]})
      return false
    })
    return {...batch, messages: fresh}
  }

  function receive(batch: Batch, automatic: boolean) {
    if (batch.turn) turn = batch.turn
    if (connection && batch.name && !automatic) {
      const before = phrase()
      connection.detected = batch.name
      if (before !== phrase() && !capturing()) stopVoice()
    }
    if (batch.delivery) {
      awaiting = true
      if (batch.delivery === "accepted" || feedStart === undefined) feedStart = id
      return
    }
    if (batch.messages.length) {
      batch = applyEdits(batch)
      if (!batch.messages.length) return display.refresh()
    }
    if (batch.messages.length && awaiting) endActivity()
    const prior = new Set(messages.map(message => message.index))
    messages = mergeMessages(messages, batch)
    notice = batch.notice.replace("Dot", () => agent())
    const first = (batch.messages.find(message => !prior.has(message.index)) ?? batch.messages[0])?.index
    if (first !== undefined) {
      if (session.paused) unread ??= first
      else display.replies({history, question, messages}, first, automatic, capturing())
    } else if (!automatic && !capturing() && !awaiting) {
      if (messages.length) display.checked(!!batch.turn)
      else display.show("notice", notice, 5500)
    }
  }

  function watchTurn() {
    if (!connection || !turn || closed || Date.now() >= watchUntil) return
    following = followReplies(connection, turn,
      () => phase === "idle" && !saving && !session.paused,
      update => {
        receive(update, true)
        publish()
      },
      status => {
        if (follow === status) return
        if (status === "off" && awaiting) {
          endActivity()
          notice = "Reply watch ended. Check ChatGPT before repeating your message."
          if (!capturing()) display.show("notice", notice, 5500)
        }
        follow = status
        display.follow(status)
        publish()
      }, watchUntil, awaiting ? 600 : 2000)
    if (session.paused) following.pause()
  }

  // The bridge serializes turns. Accept follow-ups immediately, but only
  // take a question out of the queue when its POST can actually begin.
  function drain() {
    if (closed || !connection || busy() || capturing() || queuePaused) return
    const next = queue.shift()
    if (next) void ask(next.text)
  }

  function showQueue() {
    const last = queue.at(-1)
    if (!last || capturing()) return
    const prior = [...history, {id, question, messages}]
    for (const item of queue.slice(0, -1)) prior.push({id: -item.id, question: item.text, messages: []})
    display.show("asking", last.text, 0, prior, queue.length)
  }

  function submit(text: string) {
    if (!connection || closed || phase === "starting" || capturing() || !text.trim()) return false
    if (checkCommand(text, agent()) || isCheck(text)) {
      if (busy()) return false
      void ask(CHECK_REPLIES)
    } else if (busy() || queue.length) {
      if (saving && phase === "idle") return false
      queue.push({id: ++queuedId, text: text.trim()})
      showQueue()
      drain()
      publish()
    } else void ask(text.trim())
    return true
  }

  async function ask(text: string) {
    if (!connection || busy() || capturing() || closed) return
    const watching = follow !== "off"
    const pending = stopFollowing()
    const previousId = id
    const check = isCheck(text)
    const after = !check && feedStart !== undefined ? turn : undefined
    phase = check ? "checking" : "asking"
    notice = error = ""
    unread = undefined
    if (!check) {
      endActivity()
      // Only the new question and an opaque continuation handle go over
      // the wire. Keep the conversation itself local to the phone.
      if (messages.length || question) history.push({id, question, messages})
      id++
      turn = undefined
      watchUntil = 0
      question = text
      messages = []
    }
    publish()
    try {
      if (check && awaiting) display.cancelCapture()
      else if (check && messages.length) display.check({history, question, messages})
      else display.show(phase, check ? "Looking for new messages…" : text, 0, history)
      const inFlight = pending && await pending
      if (closed) return
      // A scoped read that began just before a new question may already
      // have marked a message seen. Keep it with the previous answer.
      if (!check && inFlight?.messages.length) {
        const previous = history.find(item => item.id === previousId)
        if (previous) {
          const update = applyEdits(inFlight)
          previous.messages = mergeMessages(previous.messages, update)
          display.refresh()
          publish()
        }
      }
      if (!check && !session.paused) {
        stopActivity = watchActivity(connection, next => {
          if (responding === next) return
          responding = next
          display.responding(next)
          publish()
        })
      }
      const batch = check && inFlight ? inFlight : await askDot(connection, text, check ? turn : undefined, after)
      if (closed) return
      if (batch.turn && batch.turn !== turn) watchUntil = Date.now() + FOLLOW_MS
      if (!check && !batch.delivery) feedStart = undefined
      if (check && !batch.turn) endActivity()
      receive(batch, false)
      if (batch.turn) watchTurn()
      else if (check) watchUntil = 0
    } catch (reason) {
      if (closed) return
      error = errorMessage(reason).replace("Dot", () => agent())
      queuePaused = queue.length > 0
      if (!capturing()) display.show("error", error)
      if (check && watching && reason instanceof BridgeError && reason.transient) watchTurn()
      else endActivity()
    } finally {
      if (!awaiting) endActivity()
      phase = "idle"
      if (!closed) {
        startVoice()
        drain()
        publish()
      }
    }
  }

  function clearTurn() {
    endActivity()
    feedStart = undefined
    stopFollowing()
    question = notice = error = lastVoice = ""
    queue = []
    queuePaused = false
    messages = []
    history = []
    id++
    turn = unread = undefined
    watchUntil = 0
    display.clear()
  }

  // Serialize credential writes and suspend speech while verifying a change.
  async function save(next: Connection | null, verify: boolean) {
    saving = true
    const micOnly = next && !verify
    if (!micOnly) display.clear()
    stopVoice()
    publish()
    try {
      if (next) {
        if (verify && next.openRouterKey && next.openRouterKey !== connection?.openRouterKey) {
          const message = await checkScribe(next.openRouterKey)
          if (message) return {field: "openRouterKey" as const, message}
        }
        if (verify) Object.assign(next, await verifyBridge(next))
        await session.secrets.set(SECRET, next)
      } else {
        await session.secrets.delete(SECRET)
      }
      if (!next || next.url !== connection?.url || next.token !== connection?.token) clearTurn()
      connection = next
      if (!micOnly) error = ""
      return null
    } catch (reason) {
      // Even if the device could not save a pause or forget, stop listening.
      if (!next?.enabled && connection) connection.enabled = false
      return {message: errorMessage(reason)}
    } finally {
      saving = false
      startVoice()
      drain()
      publish()
    }
  }

  session.ui.onOpen(publish)
  session.onVisibilityChange?.(visibility => {
    if (visibility === "foreground" && !session.paused) following?.resume()
  })
  session.onCapabilitiesChange(publish)
  session.ui.handle("read", state)
  session.ui.handle("send", ({text}) => typeof text === "string" && submit(text))
  session.ui.on("unqueue", ({id}) => {
    const index = queue.findIndex(item => item.id === id)
    if (index === -1) return
    queue.splice(index, 1)
    if (!queue.length) {
      queuePaused = false
      if (!capturing() && phase === "asking") display.show("asking", question, 0, history)
      else if (!capturing() && phase === "checking") display.check({history, question, messages})
    } else showQueue()
    publish()
  })
  session.ui.on("sendNext", () => {
    if (!queuePaused || busy() || capturing()) return
    queuePaused = false
    drain()
  })
  session.ui.handle("connect", async input => {
    if (busy()) return {message: "Wait for the current request to finish."}
    const next = configure(input, connection, session.wakeWord.isAvailable)
    if ("message" in next) return next
    return save(next, true)
  })
  session.ui.on("listen", async ({enabled}) => {
    if (saving || capturing() || !connection || typeof enabled !== "boolean") return
    const failure = await save({...connection, enabled}, false)
    if (failure) {
      error = failure.message
      publish()
    }
  })
  session.ui.on("forget", async () => {
    if (busy()) return
    const failure = await save(null, false)
    if (failure) {
      error = failure.message
      publish()
    }
  })
  session.ui.on("check", () => { if (phase === "idle") void ask(CHECK_REPLIES) })
  session.ui.on("cancel", () => voice?.cancel())
  session.ui.on("clear", () => {
    if (phase !== "idle" || capturing() || saving) return
    clearTurn()
    publish()
  })
  function exchange(requested = id) {
    return requested === id ? {question, messages} : history.find(h => h.id === requested)
  }
  session.ui.on("show", ({id: requested}) => {
    const replay = exchange(requested)
    if (phase !== "idle" || capturing() || !replay) return
    const prior = requested === undefined || requested === id ? history : history.filter(h => h.id < requested)
    if (replay.messages.length) display.replies({...replay, history: prior}, replay.messages.at(-1)?.index)
    else if (awaiting && replay.question) display.show("asking", replay.question, 0, prior)
  })
  session.ui.on("link", ({id, index, part}) => {
    const target = exchange(id)?.messages.find(m => m.index === index)?.runs?.[part]
    if (target?.style === "link" && target.href) session.system.openUrl(target.href)
  })
  session.input.onSemantic("select", () => {
    if (!display.handlesInput()) return
    if (capturing()) voice?.cancel()
    else display.select()
  })
  // Always On can deliver a glasses or phone launch to an existing session
  // without opening a phone page or repeating the ready handshake.
  function activate() {
    if (phase !== "idle") return
    display.dismissPrevious()
    startVoice()
    publish()
  }
  session.onLaunch(activate)
  session.on("ready", async () => {
    try {
      const saved = await session.secrets.get<Connection>(SECRET)
      if (saved) {
        const checked = configure(saved, null, true)
        if ("message" in checked || typeof saved.enabled !== "boolean") {
          error = "The saved bridge settings are invalid. Connect again."
        } else connection = {...checked, detected: agentName(saved.detected), activity: saved.activity === true, enabled: saved.enabled}
      }
    } catch (reason) {
      error = errorMessage(reason)
    }
    phase = "idle"
    activate()
  })
  session.onPause(() => {
    if (!awaiting) endActivity()
    following?.pause()
    stopVoice()
    drain()
    publish()
  })
  session.onResume(() => {
    startVoice()
    following?.resume()
    if (unread !== undefined) {
      display.replies({history, question, messages}, unread)
      unread = undefined
    }
    publish()
  })
  session.permissions.onUpdate(() => {
    if (!session.transcription.hasPermission) {
      if (capturing()) display.clear()
      stopVoice()
      drain()
    }
    startVoice()
    publish()
  })
  session.onBeforeDisconnect(() => {
    closed = true
    queue = []
    endActivity()
    stopFollowing()
    stopVoice()
  })
}
