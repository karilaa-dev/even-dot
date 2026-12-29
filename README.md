# Even Dot

Talk to your existing ChatGPT Dot from Even Realities G2 glasses.
Your agent keeps its conversation, memory and tools in ChatGPT.

**[Download Even Dot 1.3.0 for Glassly](https://github.com/karilaa-dev/even-dot/releases/download/glassly-v1.3.0/dev.karilaa.evendot-1.3.0.gls)** · [Install on your phone](glassly/README.md#install-and-connect) · [Set up the bridge](#private-web-login)

This repository contains two components.

- The **[Glassly miniapp](glassly/)** listens for your wake phrase, transcribes
  with Glassly or OpenRouter and shows replies on your glasses and phone.
- The **[self-hosted bridge](src/)** connects to your paired Dot. It receives
  text and returns replies and activity updates. Run it on a private server
  using [Docker](#docker) or [native Linux](#native-linux).

The `.gls` installer contains only the miniapp. If you already have a bridge,
reuse its HTTPS URL and connection token. This unofficial integration uses
private ChatGPT endpoints that can change or block access.

## Connect Glassly

1. Set up [private web login](#private-web-login) or
   [manual credentials](#unraid-with-existing-credentials). Keep your existing
   connection token if you already have one.
2. [Install Even Dot in Glassly](glassly/README.md#install-and-connect). Enter
   the private HTTPS bridge URL and connection token. Tap **Connect & listen**.
   This verifies the connection without messaging your agent.
3. Open Even Dot from your glasses or phone. When listening is enabled,
   the glasses stay clear until you say your wake phrase. Starting with
   1.3.0, automatic mode uses **Hey Glassly** on phones with the local
   detector. Ask your question immediately after the phrase.
   You can also type. Short replies appear together. Longer answers advance
   on their own, and tapping a link label on the phone opens its destination.

Keep **Always On** enabled for Even Dot to hear your phrase while other
apps are open. On G2 with Glassly firmware, allow display surfaces to see
replies alongside those apps. **Pause** stops Even Dot’s voice listener.
Even Dot defaults to your [Glassly transcription source](https://docs.glasslyos.com/app-devs/core-concepts/microphone/speech-to-text/).
For streaming English and Russian transcription, select
[OpenRouter · Scribe v3 Live](glassly/README.md#openrouter-streaming) in Even Dot settings.
This option sends audio directly from your phone to OpenRouter after wake-up.
Custom phrases, including **Hey Even**, use continuous transcription while
listening. On older versions or with a saved custom phrase, choose the
[local Hey Glassly detector](https://docs.glasslyos.com/app-devs/core-concepts/microphone/wake-word/)
to start transcription only after a wake. Only the final question goes to the
bridge. See the [miniapp guide](glassly/README.md) for privacy, controls and
compatibility with older bridge versions.

## Private web login

For a personal, self-hosted instance, you can sign in on the bridge website
without installing Beeper or copying ChatGPT credentials. This uses a private
[Codex app-server device login](https://developers.openai.com/codex/app-server#auth-endpoints).
The standard third-party ChatGPT OAuth scopes do not include Dot messaging.
This integration is experimental. OpenAI may restrict access to the private
Dot endpoints. Only use a server you trust with broader account access.

1. Select your primary Dot in ChatGPT. Open the private HTTPS site on a device
   owned by the configured Tailscale user. Choose **Sign in with ChatGPT**.
2. Select and copy the one-time code, choose **Continue on OpenAI**, and approve Codex
   on `auth.openai.com` using the same ChatGPT account. If prompted, enable
   device-code sign-in in ChatGPT security settings. Never share the code.
3. Return to the tab. Once the server verifies your Dot, select **Create
   connection token**. Select and copy it immediately. The page shows it once.
   Replacing it invalidates the old token.
4. Use the API URL and token to [connect Glassly](#connect-glassly)
   or [another bridge client](#other-bridge-clients).

### Server configuration

Web login is opt-in. Start with a new private data directory owned by
`10001:10001`, mode `0700`, mounted at `/data`. Use a loopback-only binding such
as `-p 127.0.0.1:18089:8080` and a private [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve#identity-headers)
HTTPS proxy. On Unraid, remove the template's normal port mapping and set
the loopback binding in Extra Parameters. Add these three environment variables.

| Variable | Value |
| --- | --- |
| `LOGIN_HOST` | Exact HTTPS hostname, without scheme or path |
| `LOGIN_PROXY_IP` | Source IP of the trusted proxy as seen inside the container, often the Docker bridge gateway |
| `LOGIN_OWNER_SHA256` | Lowercase hex SHA-256 of your lowercase Tailscale login name, without a trailing newline |

The proxy must strip and set `Tailscale-User-Login`. Only trust a proxy IP
that untrusted clients cannot use. Keep the origin off the LAN and the public
internet. Tagged clients lack user identity and cannot manage login.
The bridge API still requires its own token.

Blood renders the setup page on the server. The page refreshes while sign-in
is pending. It uses standard HTML forms and selectable fields, so it works
with JavaScript disabled.

The Docker image includes the pinned Codex app-server. It runs over stdio
only for sign-in and renewal, with a dedicated profile under `/data/login-*`.
The server checks the same account, room and members on reconnect. Protect
the entire volume and its backups. Session state is unencrypted. If the
session expires, return to the site and sign in again with the same account.

## Unraid with existing credentials

This alternative uses a local terminal for setup. Leave the web login
variables unset. Existing manual configurations keep using this mode.

1. Select your primary Dot in ChatGPT. Have your own ChatGPT **access token**
   and renewable **session token** ready. These are account credentials with
   broader access than messaging. An OpenAI API key won't work. Generate a
   separate random **connection token** in a password manager (32–128 letters,
   digits, `-` or `_`). Keep it for the assistant.
2. In the Unraid terminal, prepare private storage and run offline setup.
   Enter the three values at the hidden prompts. Never put them in the XML,
   shell commands or container environment.

   ```sh
   install -d -m 0700 -o 10001 -g 10001 /mnt/user/appdata/even-dot
   docker run --rm -it --network none -v /mnt/user/appdata/even-dot:/data ghcr.io/karilaa-dev/even-dot:latest setup
   ```

3. Save [even-dot.xml](unraid/even-dot.xml) as
   `/boot/config/plugins/dockerMan/templates-user/my-even-dot.xml`.
   In **Docker → Add Container**, select **even-dot**, check the appdata path
   and host port, then apply. Keep the container port at `8080`. Allow access
   only from a trusted private network. The service speaks plain HTTP.
4. Use your private HTTPS proxy URL ending in `/v1` and the connection
   token to [connect Glassly](#connect-glassly). See [other bridge clients](#other-bridge-clients)
   for Faceclaw and Even AI settings.

The service verifies the selected DM and both members at startup. It saves
renewed ChatGPT credentials and a hash of the connection token in
`/data/config.json` (0600). Protect the volume and backups. The file is
unencrypted. To replace credentials, stop the container, repeat setup and start it again.

## Dot replies and recovery

Since version 1.2.1, Even Dot for Glassly sends questions and reads replies separately.
Once ChatGPT acknowledges a message, you can send another while the agent
is responding. The miniapp checks for answers and edits for ten minutes
after the last send. It shows messages in arrival order. Say **“Check Dot
replies”** for an immediate check without resending the question.

The bridge keeps one scoped conversation in memory. Each follow-up from the
miniapp can include the previous handle to keep watching up to six recent
questions in one read. A new conversation, restart, sign-in or token change
ends that watch. The bridge keeps message IDs, timestamps, text hashes and
opaque handles for this feature. Unsent questions stay on the phone.

For other clients and earlier app versions, the bridge waits for a verified
text reply for up to 45 seconds, even if the phone disconnects. A persistent
signal stream wakes reads with a 1.5-second polling fallback. A manual check
can retrieve late replies for ten minutes after the first answer or an
acknowledged timeout. The bridge serializes each send or check.

After a user message outside the watched conversation, the bridge requires
an explicit link to a watched question until the next recognized send.
Avoid simultaneous chats or scheduled
messages in the same DM. Unlinked messages cannot always be distinguished.
Handle cards and approvals in ChatGPT.

If delivery is uncertain, **check for a late reply before repeating the
question**. The bridge never automatically replays it. A timeout, lost
acknowledgement or interrupted process leaves an empty `pending` directory.
It protects against rapid retries for one minute from the start of the send,
including across restarts. The next question after that window automatically
reclaims the directory. An active turn stays exclusive until it finishes.

Dot streams and Even AI requests with `x-openclaw-agent-id: main` get
a readable notice when busy, timed out or uncertain. Other non-streaming
clients receive HTTP 409, 504 or 502 respectively. If a send was
acknowledged, you can use **Check Dot replies** during the wait. Without
an acknowledgement, check the conversation in ChatGPT.

## Other bridge clients

The same bridge works with Faceclaw and Even AI. These clients receive
plain text with blank lines between messages. Use **Check Dot replies**
for late answers. All clients share the paired Dot conversation.

### Connect Faceclaw

In [Faceclaw](https://github.com/jimrandomh/faceclaw#openai-compatible-assistant-providers-venice--open-webui),
choose **Settings → Assistant → On-phone → OpenAI-compatible** and use
the following settings. Protect any settings export containing your key.

| Setting | Value |
| --- | --- |
| Compatible API URL | `https://<your-private-host>/v1` |
| Compatible API key | Bridge connection token, without the `Bearer` prefix |
| Compatible model ID | `openclaw` |

Select **Discover models → ChatGPT Dot**. For Whisper transcription,
configure your OpenAI API key in Faceclaw's **API Keys** settings and
select **Voice → Transcription Provider → OpenAI (Whisper)**.
[Faceclaw sends audio to OpenAI](https://github.com/jimrandomh/faceclaw/blob/defc94be4c98443384bbaf45c537b596be56f77c/app/native/openai-stt.ts).
This may incur separate API charges.

The bridge passes the latest user text to Dot and discards the system prompt,
chat history, device context, tool catalog and tool results. Calculator
and Translate requests include brief task instructions. Translate can include
earlier speech. Dot can use its own tools but cannot invoke Faceclaw’s phone tools.

### Even AI Custom Agent

In [Even AI](https://support.evenrealities.com/hc/en-us/articles/18505639031055-Custom-Agent-Setup-Guide),
open **Settings → Agent configuration → Custom agent**. Enter a unique
name, the full URL ending in `/v1/chat/completions` and the connection
token. Saving checks the model list without messaging Dot.

If ChatGPT sends phone notifications for your Dot, the stock Even App can
[mirror them to G2](https://support.evenrealities.com/hc/en-us/articles/14274501482639-Notifications).
In Even App, enable **Settings → Notifications → Glasses**, then select
**ChatGPT** under **Sources → Mobile apps**. This can show other ChatGPT
notifications and duplicate the first reply.

## Bridge API

All routes require `Authorization: Bearer <connection-token>`.

- `GET /v1/models` lists **ChatGPT Dot** with ID `openclaw` and function
  calling disabled.
- `GET /v1/activity` returns `{"responding":true}` only during an active
  request or async watch with a recent responding signal from the verified agent in the
  paired room. Otherwise it returns `{"responding":false}`. The signal
  expires after ten seconds. This route reads memory and never contacts Dot.
- `POST /v1/chat/completions` accepts model `openclaw`, optional
  `x-openclaw-agent-id: main` and up to 512 KiB of JSON including history
  and tool definitions. The user text limit is 64 KiB. Content can be a
  string or an array of text parts. The bridge handles `Check Dot replies`
  without sending another message.

For Faceclaw, send `"stream": true` and end the message list with a user
question. The response is a `text/event-stream`. The bridge sends the
assistant role immediately, waits for a verified Dot reply, then sends its
text in `choices[0].delta.content` followed by a stop chunk and `[DONE]`.
Dot delivers complete messages. The bridge cannot show words as Dot
generates them. Authentication and validation errors return HTTP errors
before the stream opens. A failure during an open stream can return an
`error` event with a message.

Omit `stream` or set it to `false` for Even AI’s JSON response in
`choices[0].message.content`.

### Glassly message format

Add `X-Even-Dot-Format: messages` to model discovery to receive
`even_dot.name` (empty if unavailable) and `even_dot.activity` (support for
the activity endpoint). The same header on a non-streaming chat request
keeps the usual completion text and adds a top-level `even_dot` object.
It contains the agent `name`, an opaque `turn` handle and a `messages` array.
Each message has a stable zero-based `index` and the original Markdown
`text`. Replace a message at an existing index when an edit arrives.

For independent sends and reads, add `X-Even-Dot-Delivery: async` to a
new structured question. A verified acknowledgement returns an empty list,
a new handle and `even_dot.delivery` set to `accepted`. To continue, include
`X-Even-Dot-After` with the last handle on the next send. A `continued`
acknowledgement retains message indexes, so edits can update earlier
bubbles. Use the newest handle for all subsequent reads. Expired or
unrecognized continuations start a fresh conversation, as does a watch
that has already indexed 96 messages. Acknowledgements are never replies.

For a read, send the format header, the reserved user text
`Check Dot replies` and `X-Even-Dot-Turn` set to the returned handle.
An empty array means there are no updates. An empty handle means that the
turn expired or changed. A mismatched handle never consumes another
question’s replies. Omit the delivery and continuation headers on reads.

## Building and testing

The [Glassly miniapp](glassly/README.md#build-and-test) builds separately with Bun.
The bridge and its tests use [Blood 0.0.25](https://github.com/anomalyco/blood/releases/tag/v0.0.25).
[package.blood](package.blood) selects the toolchain and [package.lock](package.lock)
pins the matching HTTP and HTML packages. The supported targets are 64-bit Linux
on x86-64 and ARM64 with glibc.

Blood is [pre-alpha](https://github.com/anomalyco/blood/blob/v0.0.25/README.md).
This bridge uses the system libcurl for verified HTTPS and WebSockets, and
OpenSSL for SHA-256 and constant-time comparisons. Keep the compiler and
package pins together when updating.

### Docker

Run the test stage and build the image from the repository root.

```sh
docker build --target test .
docker build -t even-dot .
```

The build checks compiler and Codex downloads against pinned SHA-256
checksums. Tests use synthetic accounts, temporary storage and loopback
HTTP and WebSocket servers. The Docker test stage runs the suite both
normally and under ThreadSanitizer without an external network.

### Native Linux

Install Blood 0.0.25, Git, Clang, the OpenSSL development files and a
WebSocket-enabled libcurl with its development files. On Debian 13 the
system packages are `git clang ca-certificates libcurl4-openssl-dev libssl-dev`.

```sh
blood --version
blood pkg fetch
blood check
blood lint
blood test
BLOOD_CPU=generic blood build --release -o even-dot
```

The binary accepts `DATA_DIR` (default `/data`, mode 0700) and `PORT` (default
`8080`). Run `./even-dot setup` in a terminal for manual setup or start
`./even-dot` with the private web login settings above. Device login and
renewal also require `codex-app-server` 0.180.0 on `PATH`. The Docker image
includes it under the [Apache 2.0 license](licenses/codex-LICENSE).

Existing private data directories retain the same configuration format,
profile names, connection-token hashes and pending markers. Stop the running
instance before switching binaries. A saved manual configuration continues
using manual credentials even when the web login variables are set.

[AGPL-3.0](LICENSE). The Dots protocol implementation is adapted from
[Beeper’s ChatGPT Dots client](https://github.com/beeper/chatgpt-dots/tree/99a7e1d463cb3c085724a76e57cd207b110818c9/pkg/chatgpt),
copyright © 2026 Beeper. See [NOTICE](NOTICE) for attribution and licenses.
