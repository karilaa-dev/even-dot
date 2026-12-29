import {useLayoutEffect, useRef, useState, type FormEvent} from "react"
import type {DotMessage, Exchange, State} from "../shared/channels"
import {wakePhrase} from "../shared/phrase"

function Formatted({message, id}: {message: DotMessage; id: number}) {
  if (!message.runs) return message.text
  return message.runs.map(({style, text, canOpen}, part) => {
    switch (style) {
      case "heading": return <strong className="heading" key={part}>{text}</strong>
      case "strong": return <strong key={part}>{text}</strong>
      case "em": return <em key={part}>{text}</em>
      case "code": return <code key={part}>{text}</code>
      case "del": return <del key={part}>{text}</del>
      case "link": return canOpen ?
        <button key={part} className="text-link" onClick={() => glassly.send("link", {id, index: message.index, part})}>
          {text}<i aria-hidden="true" className="glyph open-link"/>
        </button> : <span className="text-link" key={part}>{text}</span>
      default: return text
    }
  })
}

function Messages({turn, agent, current}: {turn: Exchange; agent: string; current?: boolean}) {
  const mark = useRef<HTMLElement>(null)
  const first = useRef<HTMLElement>(null)
  const replied = !!turn.question && turn.messages.length > 0
  useLayoutEffect(() => {
    const receipt = mark.current, answer = first.current
    if (!receipt || !answer) return
    const fit = () => {
      const a = answer.getBoundingClientRect(), r = receipt.getBoundingClientRect()
      receipt.style.visibility = a.right + 5 > r.left && a.top < r.bottom + 3 ? "hidden" : "visible"
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(answer)
    observer.observe(answer.parentElement!)
    return () => observer.disconnect()
  }, [replied, turn.messages[0]?.index])
  return (
    <div className="turn" data-current={current}>
      {turn.question && <p className="question" dir="auto">{turn.question}
        {replied && <i className="glyph receipt" ref={mark} role="img" aria-label="Replied"/>}
      </p>}
      {turn.messages.map((m, i) => (
        <article key={m.index} ref={i === 0 ? first : null} className="answer" aria-label={agent + ", reply " + (i + 1)}>
          <p dir="auto"><Formatted message={m} id={turn.id}/></p>
        </article>
      ))}
    </div>
  )
}

function Actions({state}: {state: State}) {
  const disabled = state.phase !== "idle" || state.saving
  return (
    <div className="actions">
      <button className="quiet" disabled={disabled} onClick={() => glassly.send("check", {})}>
        <i className="glyph reload" aria-hidden="true"/>
        {state.follow === "checking" ? "Checking…" : state.follow === "retrying" ? "Retrying…" : "Check replies"}
      </button>
      {(state.messages.length > 0 || state.awaiting) && state.hasDisplay && !state.away && (
        <button className="quiet" disabled={disabled} onClick={() => glassly.send("show", {id: state.id})}>
          <i className="glyph glasses" aria-hidden="true"/>
          Show on glasses
        </button>
      )}
    </div>
  )
}

function Composer({state}: {state: State}) {
  const {phase, saving, away, enabled, active, agent, live} = state
  const [draft, setDraft] = useState("")
  const [sending, setSending] = useState(false)
  const [issue, setIssue] = useState("")
  const transcript = useRef<HTMLDivElement>(null)
  const busy = sending || saving
  const capture = phase === "listening" || phase === "transcribing"
  const phrase = wakePhrase(state.settings?.phrase ?? "", agent, state.nativeAvailable)
  const mic = away ? "Glasses disconnected" : !enabled ? "Voice paused" :
    capture ? live ? "Transcribing…" : "Listening…" : !active ? "Voice unavailable" :
      state.question || state.messages.length ? "Listening for “" + phrase + "”" : "Voice on"
  useLayoutEffect(() => {
    const words = transcript.current
    if (words) words.scrollTop = words.scrollHeight
  }, [live])

  async function send(event: FormEvent) {
    event.preventDefault()
    const text = draft.trim()
    if (busy || capture || !text) return
    setIssue("")
    setSending(true)
    try {
      const accepted = await glassly.request("send", {text})
      if (accepted) setDraft("")
      else setIssue("Wait for the current request to finish.")
    } catch {
      setIssue("Check the conversation before sending again.")
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="composer">
      <div className="line mic-bar">
        <span role="status" className="mic">
          <span className="signal" aria-hidden="true" data-active={active} data-speaking={capture}><i/><i/><i/><i/><i/></span>
          <span>{mic}</span>
        </span>
        {capture ?
          <button className="quiet" onClick={() => glassly.send("cancel", {})}>Cancel</button> :
          state.micAllowed &&
          <button className="quiet" disabled={busy} onClick={() => glassly.send("listen", {enabled: !enabled})}>
            {enabled ? "Pause" : "Resume"}
          </button>}
      </div>
      <div role="alert">{issue}</div>
      <form className="compose" onSubmit={send}>
        {capture ?
          <div className="dictation" ref={transcript} dir="auto">{live || "Ask your question…"}</div> :
          <input value={draft} onChange={event => { setDraft(event.target.value); setIssue("") }}
            dir="auto" aria-label="Message" placeholder={"Message " + agent} enterKeyHint="send"
            autoComplete="off" maxLength={4096} readOnly={sending}/>}
        {!capture && <button type="submit" className="send" aria-label="Send message" disabled={busy || !draft.trim()}>
          <i className="glyph send-icon" aria-hidden="true"/>
        </button>}
      </form>
    </div>
  )
}

export function Chat({state, hidden}: {state: State; hidden: boolean}) {
  const {agent, question, messages, history, phase, request, queue, error, notice} = state
  const thread = useRef<HTMLDivElement>(null)
  const reading = useRef(false)
  const [below, setBelow] = useState(false)
  const latest = messages.at(-1)
  const empty = !question && !messages.length && !notice && !history.length && !queue.length && !request
  const pending = !!request
  const capture = phase === "listening" || phase === "transcribing"
  const phrase = wakePhrase(state.settings?.phrase ?? "", agent, state.nativeAvailable)
  const status = request === "asking" || state.awaiting ? state.responding ? agent + " is responding" : "Waiting for " + agent :
    request === "checking" ? "Checking replies" : ""

  // Align the first line of a long incoming message with the top of the
  // viewport. If it fits, leave as much earlier conversation visible as possible.
  function goToLatest() {
    const pane = thread.current
    if (!pane || !pane.clientHeight) return
    const target = pane.querySelector<HTMLElement>(".queued:last-child") ?? pane.querySelector<HTMLElement>("[data-current] > :last-child")
    if (target) {
      const top = target.getBoundingClientRect().top - pane.getBoundingClientRect().top
      pane.scrollTop += top - parseFloat(getComputedStyle(pane).paddingTop)
    } else pane.scrollTop = pane.scrollHeight
    reading.current = false
    setBelow(false)
  }
  useLayoutEffect(goToLatest, [state.id, latest?.index, latest?.text, queue.at(-1)?.id, hidden])
  useLayoutEffect(() => {
    const pane = thread.current
    if (!pane) return
    const resize = new ResizeObserver(() => {
      if (!reading.current) goToLatest()
    })
    resize.observe(pane)
    return () => resize.disconnect()
  }, [])
  useLayoutEffect(() => {
    const pane = thread.current
    if (pane && (notice || error || phase === "checking")) pane.scrollTop = pane.scrollHeight
  }, [notice, error, phase === "checking"])

  return (
    <section className="chat" hidden={hidden} aria-label={"Conversation with " + agent}>
      <div className="thread" ref={thread} role="log" aria-label="Messages" tabIndex={0}
        onScroll={event => {
          const p = event.currentTarget
          const top = (p.querySelector(".queued:last-child") ?? p.querySelector("[data-current] > :last-child"))?.getBoundingClientRect().top
          const distance = top === undefined ? 0 : top - p.getBoundingClientRect().top - parseFloat(getComputedStyle(p).paddingTop)
          reading.current = p.scrollHeight - p.scrollTop - p.clientHeight > 8 && Math.abs(distance) > 3
          setBelow(reading.current && distance > 28)
        }}>
        {empty ? (
          <div className="welcome">
            <h2>{capture ? "Ask " + agent : state.active ? "Say “" + phrase + "”" : "Message " + agent}</h2>
            <p>{capture ? "Pause when you’re done to send." : state.active ? "Then ask your question, or type below." :
              state.away ? "Type below while your glasses are offline." :
                state.enabled ? "Type your question below." : "Type below or resume voice input."}</p>
            {error && <p role="alert">{error}</p>}
            {!capture && <Actions state={state}/>}
          </div>
        ) : (
          <>
            {history.map(turn => <Messages key={turn.id} turn={turn} agent={agent}/>)}
            <Messages turn={state} agent={agent} current/>
            {status && <div className="waiting" role="status">
              <span aria-hidden="true"><i/><i/><i/></span>{status}
            </div>}
            {notice && <p className="notice">{notice}</p>}
            <div role="alert">{error}</div>
            {!!queue.length && <div aria-label="Outgoing messages">
              {queue.map(item => <div className="queued" key={item.id}>
                <p className="question" dir="auto">{item.text}</p>
                <div>{state.queuePaused ? "On hold" : "Queued"}
                  <button className="quiet" onClick={() => glassly.send("unqueue", {id: item.id})}>Remove</button>
                </div>
              </div>)}
            </div>}
            {state.queuePaused && <button className="quiet" disabled={pending || capture || state.saving}
              onClick={() => glassly.send("sendNext", {})}>Send next message</button>}
            {!pending && <Actions state={state}/>}
          </>
        )}
      </div>
      {below && <button className="latest" onClick={goToLatest}>Latest ↓</button>}
      <Composer state={state}/>
    </section>
  )
}
