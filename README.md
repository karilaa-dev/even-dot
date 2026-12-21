# even-dot

Use your existing personal ChatGPT Dot as an [Even AI Custom Agent](https://support.evenrealities.com/hc/en-us/articles/18505639031055-Custom-Agent-Setup-Guide).
One instance shares one conversation across all requests. Text only. This is an
unofficial integration with an undocumented protocol that can change or block access.

## Unraid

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

Only one question can be active (HTTP 409 if busy). The service sends once,
then reads after the acknowledged message ID. A persistent signal stream wakes
reads immediately, with a 1.5-second fallback while waiting. If the phone
disconnects, the service still waits up to 45 seconds total for the reply.

The service prefers an explicit reply to the sent message. Without a reply link,
it uses the first newer text from the verified Dot before another user turn.
Avoid simultaneous chats or scheduled messages in the same DM. Unlinked
messages cannot always be distinguished. Handle cards and approvals in ChatGPT.

A timeout (504), uncertain delivery (502) or interrupted send leaves a
`pending` marker. If requests keep returning 409, **check the conversation in
ChatGPT and wait for the turn to finish**. Stop the container, clear the marker
with the command below, then start it again. This does not resend anything.

```sh
docker run --rm --network none -v /mnt/user/appdata/even-dot:/data ghcr.io/karilaa-dev/even-dot:latest resume
```

## API and development

Both routes require `Authorization: Bearer <connection-token>`.

- `GET /v1/models` lists `openclaw`.
- `POST /v1/chat/completions` accepts model `openclaw`, optional
  `x-openclaw-agent-id: main` and up to 64 KiB of JSON. Only the latest
  `user` text is forwarded. The non-streaming reply is in `choices[0].message.content`.

Build with Go 1.27 using `go build .` or `docker build -t even-dot .`.
Run `go test -race ./...` and `go vet ./...` offline after downloading modules.
The binary accepts `DATA_DIR` (default `/data`, mode 0700) and `PORT` (default `8080`).
Use `even-dot setup` before running `even-dot`.

[AGPL-3.0](LICENSE). Uses [Beeper's ChatGPT Dots client](https://github.com/beeper/chatgpt-dots/tree/99a7e1d463cb3c085724a76e57cd207b110818c9/pkg/chatgpt),
copyright © 2026 Beeper. See [NOTICE](NOTICE) for dependency licenses.
