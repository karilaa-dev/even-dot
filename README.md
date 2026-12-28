# even-dot

Talk to your **existing ChatGPT Dot** from Even Realities G2 using
[Faceclaw’s built-in assistant](https://github.com/jimrandomh/faceclaw#openai-compatible-assistant-providers-venice--open-webui)
or the [stock Even AI Custom Agent](https://support.evenrealities.com/hc/en-us/articles/18505639031055-Custom-Agent-Setup-Guide).
Both use the same private conversation, Dot memory and Dot tools. Every
chat request goes through Dot messaging. Your Dot controls which model it uses.

Faceclaw handles voice input, display and the assistant session. The bridge
accepts text only. Codex provides device sign-in and renewal. This unofficial
integration uses private ChatGPT endpoints that can change or block access.

## Connect Faceclaw

1. Set up [private web login](#private-web-login) or
   [manual credentials](#unraid-with-existing-credentials). Existing connection
   tokens still work for chat. Keep the bridge on private HTTPS and
   protect any exported Faceclaw settings.
2. In **Settings → Assistant**, select **On-phone** for **Assistant backend**
   and **OpenAI-compatible** for **Assistant model**. The separate Bridge host,
   port and token fields are unused in this mode.

   | Setting | Value |
   | --- | --- |
   | Compatible API URL | `https://<your-private-host>/v1` |
   | Compatible API key | Bridge connection token, without the `Bearer` prefix |
   | Compatible model ID | `openclaw` |

3. Select **Discover models → ChatGPT Dot**. Faceclaw requires a model ID.
   The bridge uses `openclaw` as an alias for your paired Dot. Discovery
   checks the key without sending a message. Say **“Hey Even”** and ask a
   question, or say **“Check Dot replies”** to check for late answers.
4. For voice input, enter your OpenAI API key in **Settings → API Keys →
   OpenAI key**. Then select **Settings → Voice → Transcription Provider →
   OpenAI (Whisper)**. Keep the bridge connection token in Assistant settings.

[Faceclaw streams audio directly to OpenAI](https://github.com/jimrandomh/faceclaw/blob/defc94be4c98443384bbaf45c537b596be56f77c/app/native/openai-stt.ts).
OpenAI bills API usage separately from ChatGPT. The bridge receives the
transcribed question as text. It needs no audio uploads or OpenAI API key.

**What reaches Dot.** For regular questions, the bridge sends the latest
user text. It discards Faceclaw’s system prompt, history, device context,
tool catalog and tool results. For Calculator’s spoken rewrite and Translate,
it adds a short task instruction to Faceclaw’s request. Translate may include
earlier speech in that request. These appear as messages in your Dot conversation,
so they share its response time and one-question-at-a-time limit.

Dot can use its own tools. Its messaging interface has no structured way to
invoke Faceclaw’s phone tools. The bridge advertises function calling as
disabled and treats Dot replies as display text. Handle Dot approvals and
interactive cards in ChatGPT. The former Even Hub plugin, raw audio endpoint
and reply polling endpoint have been removed.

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
4. [Connect Faceclaw](#connect-faceclaw) using the API URL and token.
   For **Even AI → Settings → Agent configuration → Custom agent**, use a
   unique name, the full Chat Completions URL shown under **Even AI Custom
   agent** and the same connection token.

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
4. For [Faceclaw](#connect-faceclaw), use your private HTTPS proxy URL
   ending in `/v1`. Mobile clients may block plain HTTP.
   For **Even AI → Settings → Agent configuration → Custom agent**, enter a
   unique name such as **My Assistant**, the full URL
   `http://<UNRAID_LAN_IP>:8080/v1/chat/completions` (use your host port)
   and only the **connection token**. Save checks the model list without
   messaging the Dot. Select the agent and ask a question.

The service verifies the selected DM and both members at startup. It saves
renewed ChatGPT credentials and a hash of the connection token in
`/data/config.json` (0600). Protect the volume and backups. The file is
unencrypted. To replace credentials, stop the container, repeat setup and start it again.

## Dot replies and recovery

The bridge returns **as soon as it finds a verified text reply**. If several
messages are already available, it joins them in chronological order with
blank lines. The glasses show labels for Markdown links and simple HTML
anchors. Standalone URLs stay visible. The original Dot conversation keeps
its links. A completed answer cannot receive later messages automatically.

Say **“Check Dot replies”** to see any new or edited messages for your last
question. The bridge checks once without sending a message to Dot. You can
repeat the check for 10 minutes after the first reply or an acknowledged
send that timed out. A new question, restart, sign-in or token change
clears the previous check. Faceclaw and Even AI share the same record of seen
replies. The bridge keeps only message IDs, timestamps and text hashes in
memory for this feature.

If ChatGPT sends phone notifications for your Dot, the stock Even App can
[mirror them to G2](https://support.evenrealities.com/hc/en-us/articles/14274501482639-Notifications).
In Even App, enable **Settings → Notifications → Glasses**, then select
**ChatGPT** under **Sources → Mobile apps**. This can show other ChatGPT
notifications and duplicate the first reply.

Only one Dot question or check can be active. The bridge sends
a question once, then reads after the acknowledged message ID. A persistent
signal stream wakes reads immediately, with a 1.5-second fallback while
waiting. If the phone disconnects, the bridge still waits up to 45 seconds
total for the first reply.

After another user message, the bridge only accepts replies explicitly
linked to the original question. Avoid simultaneous chats or scheduled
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

## Bridge API

All routes require `Authorization: Bearer <connection-token>`.

- `GET /v1/models` lists **ChatGPT Dot** with ID `openclaw` and function
  calling disabled.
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

## Building and testing

The application and its tests use [Blood 0.0.25](https://github.com/anomalyco/blood/releases/tag/v0.0.25).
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
