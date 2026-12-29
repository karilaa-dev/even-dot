import {useEffect, useRef, useState, type FormEvent} from "react"
import {MiniappHeader, useColorScheme, useSafeArea} from "@glassly/miniapp/react"
import {NATIVE_PHRASE, type ScribeOptions, type SetupError, type State} from "../shared/channels"
import {isNative, wakePhrase, words} from "../shared/phrase"
import {Chat} from "./Chat"

function SetupForm({state, close}: {state: State; close: () => void}) {
  const {settings} = state
  const [name, setName] = useState(settings?.name ?? "")
  const [phrase, setPhrase] = useState(settings?.phrase ?? "")
  const [source, setSource] = useState(settings?.scribe ? "scribe" : settings?.localOnly ? "local" : "glassly")
  const [language, setLanguage] = useState<ScribeOptions["language"]>(settings?.scribe?.language ?? "en-ru")
  const cloud = source === "scribe"
  const previousPhrase = useRef("")
  const agent = name.trim() || state.detected || "Dot"
  const [visible, setVisible] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<SetupError | null>(null)
  const effectivePhrase = wakePhrase(phrase, agent, state.nativeAvailable)
  const native = isNative(effectivePhrase)
  const even = words(effectivePhrase).join(" ") === "hey even"
  const busy = pending || state.saving || !!state.request

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const values = new FormData(form)
    setPending(true)
    setFailure(null)
    setVisible(false)
    try {
      const problem = await glassly.request("connect", {
        url: String(values.get("url")), token: String(values.get("token")),
        name, phrase: native ? NATIVE_PHRASE : phrase, localOnly: source === "local",
        ...(cloud && {
          scribe: {language, mixed: language === "en-ru" && values.has("mixed")},
          openRouterKey: String(values.get("openRouterKey") ?? ""),
        }),
      }, {timeout: 25000})
      if (!problem) {
        close()
        return
      }
      setFailure(problem)
      if (problem.field) {
        const input = form.elements.namedItem(problem.field) as HTMLInputElement
        const group = input.closest("details")
        if (group) group.open = true
        input.focus()
      }
    } catch {
      setFailure({message: "Glassly did not respond. Reopen Even Dot to check your settings."})
    } finally {
      setPending(false)
    }
  }

  function field(name: "url" | "token" | "phrase" | "name" | "openRouterKey", hint?: string) {
    const invalid = failure?.field === name
    return {
      id: name, name, "aria-invalid": invalid,
      "aria-describedby": invalid ? "setup-error" : hint,
      autoCorrect: "off", autoCapitalize: "none", spellCheck: false, readOnly: busy,
      onInput: () => setFailure(null),
    }
  }

  const problem = (name: SetupError["field"]) => failure && failure.field === name ?
    <p role="alert" id="setup-error">{failure.message}</p> : null

  const credentials = (
    <div className="credentials">
      <p>{settings ? "Leave the token blank to keep it for this bridge." :
        "Use the details from your bridge setup page."}</p>
      <label htmlFor="url">Bridge URL</label>
      <input {...field("url")} type="url" placeholder="https://dot.example.com/v1"
        autoComplete="url" required defaultValue={settings?.url} />
      {problem("url")}
      <label htmlFor="token">Connection token</label>
      <div className="password">
        <input {...field("token")} type={visible ? "text" : "password"} autoComplete="off"
          required={!settings} placeholder={settings ? "Saved on this phone" : "Paste your token"} />
        <button type="button" className="quiet" aria-label={visible ? "Hide connection token" : "Show connection token"}
          disabled={busy} onClick={() => setVisible(!visible)}>{visible ? "Hide" : "Show"}</button>
      </div>
      {problem("token")}
    </div>
  )

  const voice = (
    <>
      <div className="pair">
        <div>
          <label htmlFor="name">Agent name</label>
          <input {...field("name", "speech-hint")} type="text" dir="auto" autoComplete="off"
            value={name} onChange={event => setName(event.target.value)} maxLength={40}
            placeholder={state.detected || "Automatic"} />
        </div>
        <div>
          <label htmlFor="phrase">Wake phrase</label>
          <input {...field("phrase", "speech-hint")} type="text" dir="auto" autoComplete="off"
            value={phrase} onChange={event => setPhrase(event.target.value)} maxLength={48}
            placeholder={wakePhrase("", agent, state.nativeAvailable)} />
        </div>
      </div>
      {problem("name")}{problem("phrase")}
      <p className="hint" id="speech-hint">
        {even && "The G2’s “Hey Even” detector only wakes Assist. Even Dot treats this as a custom phrase. "}
        {native && !state.nativeAvailable ? "The “Hey Glassly” detector is unavailable on this phone." :
          native ? "Your phone detects “Hey Glassly” locally. Ask right away. Transcription starts at wake-up." :
          cloud ? "Custom phrases use continuous on-device transcription. Download a Glassly speech model first." :
          "Glassly transcribes continuously to detect this phrase."}
        {" "}Keep Always On enabled for voice in other apps.
      </p>
      {state.nativeAvailable && (
        <button type="button" className="quiet native" disabled={busy}
          onClick={() => {
            if (!native) previousPhrase.current = phrase
            setPhrase(native ? previousPhrase.current || wakePhrase("", agent) : NATIVE_PHRASE)
            setFailure(null)
          }}>
          Use {native ? "custom phrase" : "local “Hey Glassly” detector"}
        </button>
      )}
      <div className="speech-source">
        <label htmlFor="source">Transcription</label>
        <select id="source" value={source} disabled={busy} onChange={event => {
          setSource(event.target.value)
          setFailure(null)
        }}>
          <option value="glassly">Glassly default</option>
          <option value="local">On device only</option>
          <option value="scribe">OpenRouter · Scribe v3 Live</option>
        </select>
        {cloud ? <>
          <label htmlFor="language">Recognize</label>
          <select id="language" value={language} disabled={busy}
            onChange={event => setLanguage(event.target.value as ScribeOptions["language"])}>
            <option value="en-ru">English + Русский</option>
            <option value="en">English</option>
            <option value="ru">Русский</option>
          </select>
          {language === "en-ru" && <label className="option">
            <input type="checkbox" name="mixed" disabled={busy} defaultChecked={settings?.scribe?.mixed}/>
            <span>Mix languages in a sentence
              <small>May pick up other languages or background speech.</small>
            </span>
          </label>}
          <label htmlFor="openRouterKey">OpenRouter API key</label>
          <input {...field("openRouterKey", "router-hint")} type="password" autoComplete="off"
            placeholder={settings?.scribe ? "Leave blank to keep saved key" : "sk-or-…"} required={!settings?.scribe}/>
          {problem("openRouterKey")}
          <p className="hint" id="router-hint">Use a key with Global Realtime access. After wake-up, audio streams
            to OpenRouter and ElevenLabs. Session charges apply. The key stays in Glassly’s secure storage.</p>
        </> : <p className="hint">
          {source === "local" ? "Requires a speech model downloaded in Glassly." : "Follows your Glassly transcription settings."}
          {settings?.scribe && " Saving removes your OpenRouter key from this phone."}
        </p>}
      </div>
    </>
  )

  return (
    <form className="setup" method="post" onSubmit={connect} aria-labelledby="heading" noValidate>
      <h1 id="heading">{settings ? "Voice" : "Connect your Dot"}</h1>
      {settings ? <>
        {voice}
        <details className="connection">
          <summary>Bridge <span>{new URL(settings.url).host}</span></summary>{credentials}
        </details>
      </> : <>
        {credentials}
        <details className="voice-settings">
          <summary>Voice settings <span>{native || phrase || name ? effectivePhrase : "Automatic"}</span></summary>
          {voice}
        </details>
        <p className="hint">{!state.micAllowed ? "You can type now. Allow microphone access in Glassly to use voice." :
          native ? "Say “Hey Glassly” to start transcription" + (cloud ? " with OpenRouter." : ", even in another app.") :
          cloud ? "On-device transcription listens continuously. Scribe receives audio after wake-up." :
          "Glassly transcribes continuously, even in other apps, to catch " + (phrase || name ?
            "“" + wakePhrase(phrase, agent) + "”." : "“Hey” and your agent’s name.")}</p>
      </>}
      {problem(undefined)}
      {!settings && state.error && !failure && <p role="alert">{state.error}</p>}
      <div className="line save">
        <button type="submit" className="primary" disabled={busy}>
          {pending ? "Checking settings…" : settings ? "Save settings" : state.micAllowed ? "Connect & listen" : "Connect"}
        </button>
        {settings && <button type="button" className="quiet" onClick={close} disabled={busy}>Cancel</button>}
      </div>
      {settings && (
        <>
          {(state.question || state.messages.length > 0 || state.notice) && <div className="clear-history">
            <button className="quiet" type="button" disabled={busy || state.phase !== "idle"} onClick={() => {glassly.send("clear", {}); close()}}>
              Clear chat on this phone
            </button>
            <p className="hint">Your conversation in ChatGPT stays intact.</p>
          </div>}
          <details>
            <summary>Disconnect this phone</summary>
            <p className="hint">Remove saved credentials and chat from this phone. Your conversation in ChatGPT stays intact.</p>
            <button type="button" className="danger" disabled={busy}
              onClick={() => glassly.send("forget", {})}>Forget bridge</button>
            {state.error && <p role="alert">{state.error}</p>}
          </details>
        </>
      )}
    </form>
  )
}

export function App() {
  const [state, setState] = useState<State | null>(null)
  const [editing, setEditing] = useState(false)
  const {insets} = useSafeArea()
  const scheme = useColorScheme()
  const heading = useRef<HTMLElement>(null)
  useEffect(() => {
    const off = glassly.on("state", setState)
    glassly.ready()
    return off
  }, [])
  useEffect(() => {
    glassly.setBackgroundColor(getComputedStyle(document.documentElement).backgroundColor)
  }, [scheme])
  const screen = !state || state.phase === "starting" ? "Starting" : !state.settings ? "Connect your Dot" :
    editing ? "Settings" : "Chat"
  useEffect(() => {
    if (!state?.settings) setEditing(false)
  }, [!!state?.settings])
  useEffect(() => {
    document.title = screen + " · Even Dot"
    heading.current?.focus()
    window.scrollTo(0, 0)
  }, [screen])

  const chat = screen === "Chat"
  return (
    <div className={chat ? "shell conversing" : "shell"} style={{paddingTop: insets.top, paddingBottom: insets.bottom,
      paddingLeft: insets.left, paddingRight: insets.right}}>
      <MiniappHeader leftPadding={14} bottomSpacer={false}
        title={chat ? <h1 className="identity" dir="auto">{state?.agent}</h1> : <strong>{editing ? "Settings" : "Even Dot"}</strong>}
        left={editing ? undefined : <span className="mascot" aria-hidden="true"/>} onBack={editing ? () => setEditing(false) : undefined}
        right={chat && (
          <button className="quiet settings" aria-label="Settings" onClick={() => setEditing(true)}>
            <i className="glyph adjust" aria-hidden="true"/>
          </button>
        )}/>
      <main tabIndex={-1} ref={heading}>
        {!state || state.phase === "starting" ? <p role="status">Opening Even Dot…</p> :
          <>
            {state.settings && <Chat key={state.settings.url} state={state} hidden={editing}/>}
            {(!state.settings || editing) &&
              <SetupForm key={state.settings ? "edit" : "setup"} state={state} close={() => setEditing(false)}/>}
          </>}
      </main>
    </div>
  )
}
