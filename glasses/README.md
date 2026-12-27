# Even Dot for G2

Ask your existing Dot by voice and read the answer on the glasses. The G2
shows only text. The phone hosts the [Even Hub SDK](https://hub.evenrealities.com/docs/get-started/architecture),
pairs with your bridge and offers an optional **Type a question** field.
There is no browser or spoken playback on the glasses.

## Install and pair

1. Use the [bridge from this revision](../README.md#building-and-testing).
   Older servers lack the app's cross-origin support, transcription and
   reply checks. The Docker image has voice enabled. Connect the phone to
   the same private network, for example through Tailscale.
2. Use the package built for **your** HTTPS server. If you have a checkout,
   [build it below](#build-an-installable-package). In the
   [Even Hub developer portal](https://hub.evenrealities.com/login), create
   or select **Even Dot** and upload `even-dot.ehpk` as a **Private** build.
   For the app listing, choose [even-dot-icon-1bit.png](./even-dot-icon-1bit.png)
   directly from disk. This 24 × 24 icon uses only transparent pixels and
   opaque `#F4F4F4` pixels. In **Tagline**, enter
   “Ask Dot by voice. Read replies on your glasses.”
   The package lists permitted server origins. Keep personal builds private.
3. With G2 connected and Developer Mode enabled in Even App 2.2.10 or later,
   open **Even Hub → Me → Apps → Private builds**, install Even Dot and
   launch it on the phone. Allow network access and the G2 microphone.
   [Private testing](https://hub.evenrealities.com/docs/test/private-testing)
   starts from the phone. For launch from the glasses menu, use
   [Beta testing](https://hub.evenrealities.com/docs/test/beta-testing)
   with your own Even account as an active tester.
4. On first launch the address is blank. Enter your server’s **HTTPS
   address** or paste its full **Chat Completions URL**. Enter the **Even
   connection token** and tap **Pair glasses**. On upgrade, enter the same
   address and choose **Use saved token for this server** if available.
   Pairing checks the server
   without messaging Dot. Keep ChatGPT credentials out of Even App. If you
   need a new token, use [private setup](../README.md#private-web-login).
   Replacing it disconnects other clients until you update them too.

## Controls

Messages sit between two thin lines. **YOU** marks your question and
**DOT** marks the reply. Page numbers and updates appear at the top right.
The action below the message is separate from the conversation.

| Screen | Gesture | Result |
| --- | --- | --- |
| Ready or reply | Hold, speak, then release | Transcribe and review |
| Ready or reply | Tap, speak, tap again | Same flow without holding |
| Listening or transcribing | Double-tap | Cancel and return |
| Review question | Swipe up or down | Read the previous or next page |
| Review question | Tap | Send the question once |
| Review question | Double-tap | Discard and return |
| Reply | Swipe down or up | Next or previous page |
| Last page | Swipe down | Check for updates now |
| Ready | Swipe down | Reopen the latest reply |
| Reply | Double-tap | Return to Ready |

Wait for **Listening** before speaking. A recording ends after 30 seconds.
Check the wording before sending. To re-record, double-tap and start again.
You can also type on the phone, then confirm on the glasses. Saying
**Check Dot replies** performs the same read-only lookup as swiping down
from Ready.

A new answer appears as soon as the bridge has verified its first text.
While you read, the app checks for later text and edits, starting after
two seconds and slowing to once a minute. **Updated** means the displayed
answer changed. Your page stays selected when possible. Checks end ten
minutes after the first reply, or earlier on a new question, sign-in,
token change or server restart.

## Privacy and recovery

- Even Dot requests only the G2 microphone and network permission for the
  servers listed at packaging. Only the server you pair with receives audio. The bridge processes audio locally with whisper.cpp.
  Transcription can finish on the server after you cancel an upload. Only
  an approved question enters the ChatGPT conversation.
- After successful pairing the app saves the address and token together
  in Even App's SDK storage. Clips, drafts and answers stay in memory.
  Use **Forget connection** to clear the local pairing and enter another
  address. Use server setup to revoke a token across devices.
- If the microphone is unavailable, check the G2 permission in Even App
  and reopen Even Dot. The phone's text field remains available.
- Leaving the app cancels unfinished audio capture. If the phone reclaims
  the app, reopen it and swipe down from Ready. A question that has already
  been sent continues on the server.
- If delivery is uncertain, tap to look up that question without resending
  it. Check ChatGPT before repeating the question. The bridge automatically
  accepts new questions once the active request finishes and the
  [one-minute guard](../README.md#replies-and-recovery) expires.
  Cards and approvals stay in ChatGPT.

## Build an installable package

Use Node.js 22.18 or newer and npm in the `glasses` directory. Enter one
or more HTTPS server addresses at the prompt, separated by spaces.
Never enter a token during packaging.

```sh
npm ci
npm test
npm run pack
```

The [Even Hub network permission](https://hub.evenrealities.com/docs/build/networking)
requires each exact origin in the manifest. Wildcards are unsupported.
A package can cover several hosts and ports. Adding a new origin requires
repacking. The user still chooses the address on the phone. The app accepts
a server root, a path prefix, or a full URL ending in `/v1/chat/completions`.
To supply the permissions without a prompt, run for example

```sh
npm run pack -- https://one.example.com https://two.example.com:8443
```

The build also accepts the `EVEN_DOT_ORIGIN` environment variable.
It checks types, generates `app.local.json` and runs the
[official packager](https://hub.evenrealities.com/docs/ship/packaging).
The output is `even-dot.ehpk`. Nothing is uploaded. Share the source
to let others build with their own addresses. For a different project,
choose its reverse-domain package ID in `app.json` before packing.
Increase the version there for each subsequent upload.

## Local testing

Run `npm run dev` in this directory and `npm run sim` in a second terminal.
This opens the [official simulator](https://hub.evenrealities.com/docs/test/simulator).
Enter your test address on the phone. Development also accepts loopback
HTTP, for example `http://127.0.0.1:8080`. Use test data during
development. SDK debug output can include microphone frames in dev mode.
The release build removes those console calls.

For a quick hardware check, use a private build. Pair, cancel a recording,
review a fresh transcript, then send a harmless question and swipe through
its answer. Check a denied mic permission, reconnect the G2 and reopen the
latest reply. Verify lock and resume on the target phone using a beta build.
The simulator cannot reproduce physical permissions or the
[phone lifecycle](https://hub.evenrealities.com/docs/build/background-lifecycle).
