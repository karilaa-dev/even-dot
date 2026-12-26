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
   or select the project and upload `even-dot.ehpk` as a **Private** build.
   The package contains the server address. Keep it private.
3. With G2 connected and Developer Mode enabled in Even App 2.2.10 or later,
   open **Even Hub → Me → Apps → Private builds**, install Even Dot and
   launch it on the phone. Allow network access and the G2 microphone.
   [Private testing](https://hub.evenrealities.com/docs/test/private-testing)
   starts from the phone. For launch from the glasses menu, use
   [Beta testing](https://hub.evenrealities.com/docs/test/beta-testing)
   with your own Even account as an active tester.
4. Verify the server name shown on the phone. Paste your existing **Even
   connection token** and tap **Pair glasses**. Pairing checks the server
   without messaging Dot. Keep ChatGPT credentials out of Even App. If you
   need a new token, use [private setup](../README.md#private-web-login).
   Replacing it disconnects other clients until you update them too.

## Controls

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
| Ready or waiting for a reply | Double-tap | Open the system exit dialog |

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

- Even Dot requests only the G2 microphone and access to the single
  configured server. The bridge processes audio locally with whisper.cpp.
  Transcription can finish on the server after you cancel an upload. Only
  an approved question enters the ChatGPT conversation.
- The app saves the connection token in Even App's SDK storage under the
  configured origin. It keeps clips, drafts and answers in memory.
  **Forget connection** clears the saved token on this phone. Use server
  setup to revoke it across devices.
- If the microphone is unavailable, check the G2 permission in Even App
  and reopen Even Dot. The phone's text field remains available.
- Leaving the app cancels unfinished audio capture. If the phone reclaims
  the app, reopen it and swipe down from Ready. A question that has already
  been sent continues on the server.
- If delivery is uncertain, tap to look up that question without resending
  it. If the bridge stays busy, check ChatGPT and follow
  [server recovery](../README.md#replies-and-recovery). Cards and approvals
  stay in ChatGPT.

## Build an installable package

Use Node.js 22.18 or newer and npm from this directory. Replace the example
origin with your private server's HTTPS origin. The full chat completions
URL from setup is accepted too. Supply only the URL.

```sh
npm ci
npm test
EVEN_DOT_ORIGIN=https://dot.example.com npm run pack
```

This type-checks and bundles the app, generates `app.local.json` with one
network whitelist entry and runs the [official packager](https://hub.evenrealities.com/docs/ship/packaging).
The output is `even-dot.ehpk`. The build does not upload anything. For a
different project, choose its reverse-domain package ID in `app.json`
before packing. Increase the version there for each subsequent upload.

## Local testing

Run `npm run dev` in this directory and `npm run sim` in a second terminal.
This opens the [official simulator](https://hub.evenrealities.com/docs/test/simulator).
Development defaults to a local bridge on `http://127.0.0.1:8080`.
Loopback HTTP is limited to development. Set `EVEN_DOT_ORIGIN` on the dev
command to target a different private HTTPS bridge. Use test data during
development. SDK debug output can include microphone frames in dev mode.
The release build removes those console calls.

For a quick hardware check, use a private build. Pair, cancel a recording,
review a fresh transcript, then send a harmless question and swipe through
its answer. Check a denied mic permission, reconnect the G2 and reopen the
latest reply. Verify lock and resume on the target phone using a beta build.
The simulator cannot reproduce physical permissions or the
[phone lifecycle](https://hub.evenrealities.com/docs/build/background-lifecycle).
