"use strict";
const el = id => document.getElementById(id);
el("endpoint").value = location.origin + "/v1/chat/completions";

let timer, state;
async function request(action) {
  const options = action === "status" ? {} : {method:"POST", headers:{"X-Even-Dot":"1"}};
  const response = await fetch("/login/" + action, options);
  if (!response.ok) throw new Error("Check your private connection and reload this page.");
  if (response.status === 200) return response.json();
}
function report(message) {
  el("error").hidden = !message;
  el("error").textContent = message || "";
}
function render(s) {
  state = s;
  el("intro").hidden = s.connected || s.busy;
  el("waiting").hidden = !s.busy;
  el("connected").hidden = !s.connected || s.busy;
  el("title").textContent = s.busy ? "Approve sign-in" : s.connected ? "Your Dot is connected" : "Connect your Dot";
  el("stage").textContent = s.busy ? "Signing in" : s.paired ? "Token active" : s.connected ? "Pair Even AI" : "Private setup";
  el("challenge").hidden = !s.code;
  el("code").value = s.code || "";
  el("hint").textContent = s.code ? "Copy this code, then sign in with the account that owns your Dot." : "Waiting for OpenAI…";
  el("issue").textContent = s.paired ? "Replace connection token" : "Create connection token";
  el("replace").hidden = !s.paired;
  report(s.error);
}
async function update(action = "status") {
  clearTimeout(timer);
  try {
    if (action !== "status") await request(action);
    render(await request("status"));
    if (state.busy) timer = setTimeout(update, 1800);
  } catch (e) {
    report(e.message);
  }
}
el("start").onclick = el("again").onclick = () => update("start");
el("cancel").onclick = () => update("cancel");
el("issue").onclick = async () => {
  if (state.paired && !confirm("Replace the active token? Even App will need the new one.")) return;
  el("issue").disabled = true;
  try {
    el("token").value = (await request("token")).token;
    el("generate").hidden = true;
    el("issued").hidden = false;
    el("stage").textContent = "Token active";
    report("");
  } catch (e) {
    report(e.message);
  } finally {
    el("issue").disabled = false;
  }
};
el("done").onclick = () => {
  el("token").value = "";
  el("issued").hidden = true;
  el("generate").hidden = false;
  update();
};
for (const button of document.querySelectorAll("[data-copy]")) {
  button.onclick = async () => {
    const field = el(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(field.value);
      button.textContent = "Copied";
      setTimeout(() => button.textContent = "Copy", 2000);
    } catch {
      field.type = "text";
      field.select();
      report("Copy the selected value manually.");
    }
  };
}
if (location.protocol === "https:") update();
else report("Open the private HTTPS address to sign in.");
