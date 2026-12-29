# Even Dot for Glassly

Talk to your paired ChatGPT Dot through the [even-dot bridge](../README.md).
Speak a wake phrase or type a question. The glasses show your question on
the right and each reply in its own bubble on the left.

![Three replies and one question on a G2 with Glassly firmware](docs/glasses-chat.png)

## Install and connect

1. Use Glassly 0.5.9 or later with miniapp support.
   [Download Even Dot 1.3.0 for Glassly](https://github.com/karilaa-dev/even-dot/releases/download/glassly-v1.3.0/dev.karilaa.evendot-1.3.0.gls)
   or [build it locally](#build-and-test)
   and save the `.gls` file on your phone.
2. In the Glassly phone app, open the **main Settings screen**. If **Miniapp
   developer settings** is hidden, scroll to the bottom and **tap the version
   number 10 times quickly**. Wait for “Debug mode enabled!” If needed, turn
   on **Settings → Debug settings → Developer Tools**.
3. Under **Advanced settings**, open **Miniapp developer settings → Install
   Miniapp from File**. Select the `.gls` file and tap **Install**.
   See [Glassly’s installation guide](https://docs.glasslyos.com/app-devs/getting-started/distribution/).
4. Open **Even Dot**. Allow microphone access for voice and display surfaces
   for replies alongside other apps. You can also skip voice and type.
   On the phone, connect to the private network that serves your bridge.
5. Enter the **Compatible API URL** and **connection token** from the
   [bridge setup page](../README.md#private-web-login). An existing token
   works. For a manual bridge, use the private HTTPS address ending in
   `/v1`. Keep ChatGPT credentials and OpenAI API keys out of this form.
6. Tap **Connect & listen**. This checks the model list and saves the
   connection in Glassly’s secret store without sending a chat message.
   Say the phrase shown on your phone followed by your question, such as
   **“Hey Glassly, when should I watch the moonrise?”**

### Listening in the background

Open Even Dot from your glasses or phone. With listening enabled, it waits
in the background. A double tap while the glasses are idle opens the dashboard
with Glassly’s [default controls](https://docs.glasslyos.com/app-devs/core-concepts/input/).
Say your wake phrase to bring up the listening panel, even with the phone locked.

While the popup is active, Glassly handles Back and can offer to exit Even Dot.
To keep listening, tap once to cancel dictation or dismiss the last page of
a reply. Once the popup closes, double tap works as it did before. You can
replay replies from the phone.

Leave [Always On](https://docs.glasslyos.com/app-devs/core-concepts/miniapp-manifest/#always-on-miniapps)
enabled for Even Dot in Glassly’s app switcher. It is on by default.
Check it after an upgrade because Glassly remembers your choice.
You can close the phone page, switch to Assist and say your usual phrase.
There is no need to leave an empty Even Dot window open. If Assist also
answers “Hey Glassly”, turn off its always-listening option to use the
phrase with Even Dot alone.

If another app blocks the popup, G2 with Glassly firmware can use a temporary
[display strip](https://docs.glasslyos.com/app-devs/core-concepts/display/surfaces/)
to show live speech and automatically paged replies. Say **“Cancel”**
to dismiss dictation. Gestures stay with the other app.
The strip closes after the last page. Stock G2 lacks shared strips. If
another app owns the screen, open Even Dot to read the reply on the phone
or tap **Show on glasses** once the screen is available.

![Temporary reply strip on G2 with Glassly firmware](docs/glasses-background.png)

### How listening works

- **Hey Glassly** uses the phone’s [local wake detector](https://docs.glasslyos.com/app-devs/core-concepts/microphone/wake-word/).
  Even Dot waits for the phrase without transcribing. It shows
  **Listening** and starts question transcription at detection. Ask right
  away, even while the panel opens. Glassly buffers the first words while
  its recognizer starts. The phone may take several seconds to return text.
- **Automatic** (a blank phrase) selects **Hey Glassly** on supported phones
  starting in 1.3.0. Previously saved explicit phrases remain selected.
  On 1.2.2 or with a custom phrase, open **Settings → Use local “Hey Glassly”
  detector → Save settings** to switch. This keeps your chosen transcription
  provider. On phones without the detector, automatic mode uses “Hey” and
  the agent’s name or **Hey Dot** and requires continuous transcription.
- **Hey Even** is a custom phrase here. The [G2 firmware option](https://glasslyos.com/changelog)
  sends the hardware wake event to Glassly Assist. Turning it on does
  not enable hardware detection for Even Dot.
- **Custom phrases** use continuous transcription while
  listening. The miniapp matches whole words at the start of the transcript.
  Your [Glassly transcription setting](https://docs.glasslyos.com/app-devs/core-concepts/microphone/speech-to-text/)
  determines whether that can use cloud audio processing and transcription
  minutes. **On device only** requires a downloaded local speech model.
  It applies to this miniapp’s listener. OpenRouter mode always requests
  local recognition for custom wake phrases.
- You can say the phrase alone and then ask a question. A tap,
  **“Cancel”** or **“Отмена”** dismisses capture. It also times out after 15 seconds without
  speech updates. The bridge receives the final question as text. Audio,
  unrelated speech, partial transcripts and local chat history stay out of
  the bridge request.
- **Pause** switches off Even Dot’s microphone subscription and persists
  across restarts. Typing and late replies still work. Stopping the
  miniapp explicitly also stops its background work.

If no panel appears, check the phrase and voice status on your phone.
Check **Always On** and microphone access in Glassly. Its voice activity
and loudness filters can block quiet speech before it reaches the detector.
Leave at least two seconds between wake attempts. If the phone shows
**Listening** but the glasses stay clear, check display surface permission
and whether another app owns the screen.

### OpenRouter streaming

1. In Even Dot on your phone, open **Settings → Transcription → OpenRouter · Scribe v3 Live**.
   During first setup, expand **Voice settings** to reach the same controls.
2. Choose **English**, **Русский** or **English + Русский**. The bilingual option
   requests English as the primary language and Russian as the secondary one.
   Turn on **Mix languages in a sentence** for speech like “Проверь GitHub issues”.
   Mixed mode can pick up background speech in other languages. Detection is
   imperfect, especially on short requests. See [Scribe language options](https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/language-options).
3. Enter a personal OpenRouter key with [Realtime access in the Global region](https://openrouter.ai/docs/guides/overview/multimodal/realtime).
   Save settings to check model access. Saving does not send audio. Leave the
   key blank on subsequent edits to keep it. Switching to another transcription
   source and saving, or forgetting the bridge, removes it from Even Dot.
4. Say **Hey Glassly** and ask right away. For a custom phrase, download a
   speech model, allow offline recognition in Glassly and wait for
   **Listening** before asking.
   Partial text appears on the glasses. Pause to send the final question.

<img src="docs/phone-scribe.png" width="300" alt="Even Dot voice settings with English and Russian selected for Scribe v3 Live">

This option changes only Even Dot. Glassly stores your key in its secret store
on the phone. The background miniapp opens a paid WebSocket session directly
to OpenRouter for ElevenLabs Scribe v3 Live when microphone audio arrives after
wake-up. The Dot bridge receives only the final question. Canceling closes the
stream and prevents submission to Dot. Audio already streamed has reached the
transcription service. Sessions end after one question or at most 60 seconds.

Scribe mode keeps a local microphone subscription ready while listening.
With **Hey Glassly**, it keeps up to four seconds of audio in phone memory
to recover speech delivered between detection and the wake callback.
Only frames received after the wake timestamp are eligible for upload.
Audio queues in order while Scribe connects. Canceling discards unsent audio.
With a custom phrase, speech from the first
listening prompt stays buffered until the phone confirms the phrase.

For a custom phrase and question spoken together, Even Dot can temporarily
hold up to 12 seconds of the current speech in phone memory. It sends that
clip, including the phrase, only after local wake confirmation. This needs
Glassly voice activity events for audio before the listening prompt.

OpenRouter Realtime is in alpha. A successful catalog check does not verify
the WebSocket language options. Glassly must deliver [raw microphone audio](https://docs.glasslyos.com/app-devs/core-concepts/microphone/audio-chunks/)
in 16 kHz mono PCM. If no audio arrives, the format is unsupported or the
provider fails, the question is not sent. Try **Glassly default** to use
the original listener. No bridge update is required.

## Reading a conversation

![Transcription floating above the existing chat](docs/glasses-transcribing.png)

On G2 with Glassly firmware, your messages and the agent’s replies sit at
the same depth. They move back together and dim as the mic comes forward.
When a question or reply is visible, dictation stays at the bottom on
both G2 firmware versions. Incoming messages appear above it while you
continue speaking. Tap once to cancel only dictation. The chat stays open
on your latest reply or the page you had paused. A wake from idle still
opens just the microphone. See
[Glassly display capabilities](https://docs.glasslyos.com/app-devs/core-concepts/display/layouts/).

![The same conversation on stock G2](docs/glasses-stock.png)

- **Waiting for reply** changes to **Responding** when the bridge receives
  activity from your agent. Complete messages appear as they arrive.
- Double checks below your question mean an answer arrived. They disappear
  when a reply needs that space. The bridge has no separate read event.
- Emoji use the phone’s native font and local [Noto Emoji](https://github.com/googlefonts/noto-emoji)
  artwork on the lenses. The monochrome display uses the base glyph for skin
  tone variants. When an image is unavailable, the glasses show a text label.
  The controls use [Phosphor Bold](https://github.com/phosphor-icons/core).
  The installer includes the artwork and its license notices.
- Short replies share the screen. A new long reply opens at its first line
  and advances automatically. Tap to hold or resume. Swipe up or down to
  review the whole session, including earlier questions and answers. Tap on
  the last page to dismiss. **Show on glasses** reopens the conversation
  at the latest message.
- The glasses show link names without brackets. The main chat underlines
  links when the display has room. Tap an underlined name on the
  phone to open it. A bare web address uses the host as its label. Read
  interactive cards and approvals in ChatGPT.
- The app keeps the whole conversation in memory until you clear the chat,
  change bridges or end the miniapp session. Dismissing the popup or closing
  the phone page keeps the session active.
  **Settings → Clear chat on this phone** clears the local
  conversation. **Disconnect this phone → Forget bridge** also removes the
  saved connection. Neither changes your ChatGPT conversation.

<img src="docs/phone-chat.png" width="300" alt="A phone conversation with three replies, a named link, the mic control and the message box">

### Replies and compatibility

You can speak or type a follow-up before the previous answer arrives.
With the current bridge, each message goes out as soon as the previous
send is acknowledged. A single watch covers up to six recent questions.
The phone displays **Queued** briefly during a send or check, or until
an older bridge returns its answer. Tap **Remove** to withdraw a queued
message. If delivery fails, review the queue before tapping **Send next
message**. Closing the miniapp session discards unsent messages.

Use the bridge from this checkout for automatic name discovery, activity,
formatted links and exact message boundaries. The miniapp checks for late
messages and edits every two seconds during a burst, then slows down after
45 quiet seconds. It retries temporary read failures and checks again on
reconnect. Checks stop ten minutes after the last send, when the bridge
returns an expired handle or when you clear the chat. A check with a stale
handle cannot collect another client’s replies.

**Check replies** or **“Hey Mira, check Mira replies”** checks the latest
question without resending it. **Check Dot replies** is also understood.
The bridge keeps the check available for ten minutes after an answer or an
acknowledged timeout. For uncertain delivery, check ChatGPT before repeating
a question. See [recovery](../README.md#dot-replies-and-recovery).

Older bridges return plain completion text. The app uses blank lines as
message boundaries, offers manual reply checks and lets you set the agent
name. Link destinations stripped by the older bridge cannot be reopened.
After updating the bridge, tap **Save settings** to refresh discovery.

## Build and test

With Bun and `zip` installed, run these commands from this directory.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun test
bun run pack
```

The Glassly CLI writes `build/dev.karilaa.evendot-1.3.0.gls`. Packing
builds a production bundle locally. It does not publish a release.
The automated tests use synthetic data and no live account.

Use `bun run sim --device g2-cfw` or `bun run sim --device g2` to try the
[Glassly simulator](https://docs.glasslyos.com/app-devs/getting-started/simulator/).
In a second terminal, `bun run sim screen` prints the current frame.
After connecting a **test bridge**, `bun run sim say --interim 'Hey Mira, when'`
previews speech. A final `bun run sim say 'Hey Mira, when is moonrise?'`
sends a real request to the configured bridge. For the native detector,
use `bun run sim wake` before speaking the question. The example screens above
use a simulated agent and conversation.
