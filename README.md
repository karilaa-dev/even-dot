# even-dot

Use your personal ChatGPT Dot with the [Even Dot app for G2](glasses/README.md)
or as an [Even AI Custom Agent](https://support.evenrealities.com/hc/en-us/articles/18505639031055-Custom-Agent-Setup-Guide).
Both share one conversation. Only text goes to Dot. The bridge uses an
unofficial integration with an undocumented protocol that can change or block access.
Replies show the text of Markdown links and simple HTML anchors on the glasses.
Standalone URLs stay visible. The original Dot conversation keeps its links.

## Even Dot for G2

The [official Even Hub SDK](https://hub.evenrealities.com/docs/build/device-apis)
handles G2 microphone input, gestures and native text containers. Hold to
speak, release to review the transcript, then tap to send. Swipe through
the reply. While you read, the app checks for follow-ups and edits for up
to ten minutes. Double-tap to discard a draft or go back.

Use a bridge built from this revision. The Docker image includes a local
speech recognizer. The phone needs private HTTPS access to the bridge
and the same connection token used by Custom Agent. The phone starts with
a blank server field. Enter your own HTTPS address and token. See the
[build, installation and controls guide](glasses/README.md).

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
4. For **Even Dot**, open the app on the phone and enter the URL shown on
   the page and your token. For **Even AI → Settings → Agent configuration → Custom
   agent**, use a unique name, the full URL shown on the page and the same
   connection token. Either pairing check reads the model list without
   sending a message.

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
The Even API still requires its own token.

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
   digits, `-` or `_`). Keep it for Even App.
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
4. In **Even AI → Settings → Agent configuration → Custom agent**, enter a
   unique name such as **My Assistant**, the full URL
   `http://<UNRAID_LAN_IP>:8080/v1/chat/completions` (use your host port)
   and only the **connection token**. Save checks the model list without
   messaging the Dot. Select the agent and ask a question.

The service verifies the selected DM and both members at startup. It saves
renewed ChatGPT credentials and a hash of the connection token in
`/data/config.json` (0600). Protect the volume and backups. The file is
unencrypted. To replace credentials, stop the container, repeat setup and start it again.

## Replies and recovery

The bridge returns **as soon as it finds a verified text reply**. If several
messages are already available, it joins them in chronological order with
blank lines. Even's [Custom Agent API](https://support.evenrealities.com/hc/en-us/articles/18505639031055-Custom-Agent-Setup-Guide)
accepts one JSON response per question. The bridge can't append to it later.

Say **“Check Dot replies”** to see any new or edited messages for your last
question. The bridge checks once without sending a message to Dot. You can
repeat the check for 10 minutes after the first reply or an acknowledged
send that timed out. A new question,
restart, sign-in or token change clears the previous check. The bridge keeps
only message IDs, timestamps, an opaque turn ID and text hashes in memory
for this feature. The G2 app reads a fresh copy of the current answer.
It leaves the Custom Agent's record of which messages you have seen alone.

If ChatGPT sends phone notifications for your Dot, you can also
[mirror them to G2](https://support.evenrealities.com/hc/en-us/articles/14274501482639-Notifications).
In Even App, enable **Settings → Notifications → Glasses**, then select
**ChatGPT** under **Sources → Mobile apps**. This can show other ChatGPT
notifications and duplicate the first reply.

Only one question or check can be active. The bridge sends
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

Built-in Even AI requests with `x-openclaw-agent-id: main` get a readable
status message when busy, timed out or uncertain. Other API clients and
requests with a turn ID receive HTTP 409, 504 or 502 respectively.
If a send was acknowledged, you can use **Check Dot replies** during the
wait. Without an acknowledgement, check the conversation in ChatGPT.

## Even API

All four routes require `Authorization: Bearer <connection-token>`. They allow
cross-origin requests from the Even Hub runtime. Only their CORS preflights
are unauthenticated. Setup and login do not opt into CORS.

- `GET /v1/models` lists `openclaw`. The response header
  `X-Even-Dot-Voice` is `1` if the decoder is configured and `0` otherwise.
- `POST /v1/chat/completions` accepts model `openclaw`, optional
  `x-openclaw-agent-id: main` and up to 64 KiB of JSON. Only the latest
  `user` text is forwarded, except for the local command `Check Dot replies`.
  The non-streaming reply is in `choices[0].message.content`.
- `POST /v1/audio/transcriptions` accepts 0.5–30 seconds of raw mono
  16 kHz signed 16-bit little-endian PCM as `application/octet-stream`.
  It returns `{"text":"…"}` without asking Dot. A busy decoder returns 409,
  an empty transcript 422 and disabled voice input 503.
- `GET /v1/replies` returns `{"turn":"…","text":"…"}` for the last
  acknowledged question, including any edits and follow-ups. It returns
  204 while awaiting text or for missing, expired or mismatched receipts.
  The app sets `X-Even-Dot-Turn` to a fresh 64-digit hex ID on each chat
  POST and supplies it on subsequent GETs. This correlates responses.
  Never retry an uncertain POST, even with the same ID.

## Building and testing

The application and its tests use [Blood 0.0.23](https://github.com/anomalyco/blood/releases/tag/v0.0.23).
[package.blood](package.blood) selects the toolchain and [package.lock](package.lock)
pins the matching HTTP and HTML packages. The supported targets are 64-bit Linux
on x86-64 and ARM64 with glibc.

Blood is [pre-alpha](https://github.com/anomalyco/blood/blob/v0.0.23/README.md).
This bridge uses the system libcurl for verified HTTPS and WebSockets, and
OpenSSL for SHA-256 and constant-time comparisons. Keep the compiler and
package pins together when updating.

### Docker

Run the test stage and build the image from the repository root.

```sh
docker build --target test .
docker build -t even-dot .
```

The build checks compiler, Codex, whisper.cpp and model downloads against
pinned SHA-256 checksums. The bundled x86-64 speech decoder uses AVX2,
BMI2, FMA and F16C. On older CPUs, disable voice or build a compatible
native decoder. Tests use synthetic accounts, temporary storage and loopback
HTTP and WebSocket servers. The Docker test stage runs the suite both
normally and under ThreadSanitizer without an external network.

### Native Linux

Install Blood 0.0.23, Git, Clang, the OpenSSL development files and a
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
renewal also require `codex-app-server` 0.177.1 on `PATH`. The Docker image
includes it under the [Apache 2.0 license](licenses/codex-LICENSE).

Native voice input is opt-in. Install the CPU `whisper-cli` from
[whisper.cpp v1.9.6](https://github.com/ggml-org/whisper.cpp/tree/v1.9.6)
on `PATH` and set `WHISPER_MODEL` to the absolute path of a readable,
regular model file. The [Dockerfile](Dockerfile) pins the multilingual
`base-q5_1` model and enables it by default. Set `WHISPER_MODEL` to an empty
string to disable speech. Each transcription runs a separate local process
with a 35-second deadline. Audio and text travel over pipes and are never
written to the data directory.

Existing private data directories retain the same configuration format,
profile names, connection-token hashes and pending markers. Stop the running
instance before switching binaries. A saved manual configuration continues
using manual credentials even when the web login variables are set.

[AGPL-3.0](LICENSE). The Dots protocol implementation is adapted from
[Beeper’s ChatGPT Dots client](https://github.com/beeper/chatgpt-dots/tree/99a7e1d463cb3c085724a76e57cd207b110818c9/pkg/chatgpt),
copyright © 2026 Beeper. See [NOTICE](NOTICE) for attribution and licenses.
