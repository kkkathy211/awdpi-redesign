// AWDPI 公众号同步: the popup (also opened as a tab from the notifications, popup.html?tab=1).
const ENDPOINT = "__ENDPOINT__";
const VERSION = chrome.runtime.getManifest().version;
const $ = (id) => document.getElementById(id);
const days = (n) => n * 86400 * 1000;

if (new URLSearchParams(location.search).has("tab")) document.body.classList.add("tab");
$("ver").textContent = `第 ${VERSION} 版`;

const newer = (a, b) => {
  const x = String(a).split(".").map(Number);
  const y = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const c of children) if (c != null) e.append(c);
  return e;
}
const link = (href, text) => el("a", { href, target: "_blank", rel: "noopener" }, text);
const when = (ms) => new Date(ms).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

function reportItem(r) {
  const lines = [];
  for (const x of r.done) {
    lines.push(el("li", {}, el("span", { class: "tag t-done" }, r.dryRun ? "试运行" : "已提交"), `《${x.title}》`,
      x.category ? `（${x.category}）` : "", " ", link(x.status, "进度")));
  }
  for (const x of r.held) lines.push(el("li", {}, el("span", { class: "tag t-held" }, "待核对"), `《${x.title}》 `, link(x.review, "去核对")));
  for (const x of r.failed) lines.push(el("li", {}, el("span", { class: "tag t-failed" }, "没成功"), `《${x.title}》：${x.why}`));
  let summary = "";
  if (r.error) summary = r.error;
  else if (!lines.length) summary = `没有新文章（检查了最近 ${r.checked} 篇）`;
  return el("li", { class: "report" },
    el("div", { class: "when" }, `${when(r.at)} · ${{ page: "登录后台时", timer: "定时", manual: "手动" }[r.reason] || ""}${r.dryRun ? " · 试运行" : ""}`),
    summary ? el("div", { class: r.error ? "err" : "" }, summary) : null,
    lines.length ? el("ul", {}, ...lines) : null);
}

async function render() {
  const s = await chrome.storage.local.get(["token", "reports", "handled", "runningSince", "latest"]);
  $("setup").hidden = Boolean(s.token);
  $("main").hidden = !s.token;
  if (!s.token) return;

  const busy = Boolean(s.runningSince) && Date.now() - s.runningSince < 10 * 60 * 1000;
  $("busy").hidden = !busy;
  $("runbtn").disabled = busy;
  $("drybtn").disabled = busy;

  if (s.latest && newer(s.latest, VERSION)) {
    $("update").replaceChildren(`有新版本（第 ${s.latest} 版）。请到 `, link(`${ENDPOINT}/`, "同步表单首页"), " 下载，在扩展程序页面移除这个旧版，把新的 zip 拖进去，再输入一次团队密码。");
    $("update").hidden = false;
  }

  const held = Object.values(s.handled || {}).filter((h) => h.state === "held" && Date.now() - h.at < days(2));
  $("heldbox").hidden = !held.length;
  $("held").replaceChildren(...held.map((h) => el("li", {}, `《${h.title}》${h.why ? `（${h.why}）` : ""} `, link(h.review, "去核对"))));

  const reports = s.reports || [];
  if (reports.length) $("reports").replaceChildren(...reports.slice(0, 8).map(reportItem));
}

$("loginform").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginbtn").disabled = true;
  $("loginerr").hidden = true;
  const r = await chrome.runtime.sendMessage({ type: "login", password: $("pw").value });
  $("loginbtn").disabled = false;
  if (r?.error) {
    $("loginerr").textContent = r.error;
    $("loginerr").hidden = false;
  } else {
    $("pw").value = "";
    render();
  }
});

async function start(dryRun) {
  $("runerr").hidden = true;
  const r = await chrome.runtime.sendMessage({ type: "run", dryRun });
  if (r?.error) {
    $("runerr").replaceChildren(r.error);
    $("runerr").hidden = false;
  } else if (r?.skipped === "running") {
    $("runerr").replaceChildren("上一次检查还没有结束，请稍等。");
    $("runerr").hidden = false;
  }
  render();
}
$("runbtn").addEventListener("click", () => start(false));
$("drybtn").addEventListener("click", () => start(true));
$("logoutbtn").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "logout" });
  render();
});

chrome.storage.onChanged.addListener(render);
render();
