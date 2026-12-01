// AWDPI 公众号同步: the extension's service worker.
// When an editor is logged in to the 公众号 backend, backend.js reads the 发表记录 list with the editor's own login.
// This worker asks the AWDPI sync form (ENDPOINT) which of those articles the website already has, opens each new
// one in a background tab, reads it with reader.js (the "同步到官网" bookmark's code) and sends it to the form.
// The form publishes it, or holds it for review if it may be a reprint. Nothing about the WeChat login is stored or
// sent anywhere; only the articles go to the form.
// Runs: when a backend page loads (at most every 2 minutes), every 5 minutes while a backend tab is open, and from
// the popup ("立即检查"). It only looks at the newest 30 sends and never at anything older than 60 days.
// Only articles: 贴图 (picture posts), video and short-text posts are skipped.
const ENDPOINT = "__ENDPOINT__";
const SENDS_PER_PAGE = 10;
const MAX_PAGES = 3;
const WINDOW_DAYS = 60;
const MAX_PER_RUN = 10;
const GAP_MS = 2 * 60 * 1000;
const REVIEW_DAYS = 2; // the form keeps a held article's review page for 2 days; after that it is read again
const MAX_TRIES = 3;
const BACKEND = "https://mp.weixin.qq.com/cgi-bin/*";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const load = async (...keys) => chrome.storage.local.get(keys);
const save = (values) => chrome.storage.local.set(values);
const days = (n) => n * 86400 * 1000;

// ---------- the sync form ----------
async function api(path, body) {
  const { token } = await load("token");
  const r = await fetch(ENDPOINT + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "/ext/login") {
    await save({ token: "" });
    throw new Error("团队密码已经更换，请点工具栏上的 AWDPI 图标，重新输入团队密码。");
  }
  if (!r.ok && !data.state) throw new Error(data.error || `同步表单返回 ${r.status}`);
  if (data.version) await save({ latest: data.version });
  return data;
}

// "<__biz>-<mid>-<idx>", the same id the website keeps for every synced article.
function keyOf(item) {
  try {
    const q = new URL(item.link).searchParams;
    const biz = q.get("__biz") || item.biz;
    const mid = q.get("mid") || item.mid;
    const idx = q.get("idx") || item.idx;
    return biz && mid && idx ? `${biz}-${mid}-${idx}` : "";
  } catch {
    return "";
  }
}

// ---------- reading an article ----------
function loaded(tabId, ms) {
  return new Promise((resolve, reject) => {
    const done = (id, info) => {
      if (id !== tabId || info.status !== "complete") return;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(done);
      resolve();
    };
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(done);
      reject(new Error("文章页 30 秒内没有打开"));
    }, ms);
    chrome.tabs.onUpdated.addListener(done);
    chrome.tabs.get(tabId).then((t) => done(tabId, { status: t.status }), () => {});
  });
}

// Opens the article in a background tab and runs the bookmark's reading code in it. If WeChat shows a check
// instead of the article, the tab stays open the first time, so the editor can deal with it and use the bookmark there.
async function capture(link, keepOnFail) {
  const tab = await chrome.tabs.create({ url: link.replace(/^http:\/\//, "https://"), active: false });
  try {
    await loaded(tab.id, 30000);
    for (let i = 0; i < 4; i++) {
      await sleep(i ? 2500 : 1500);
      const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["reader.js"], world: "MAIN" });
      const data = res?.result;
      if (data && !data.error) {
        chrome.tabs.remove(tab.id).catch(() => {});
        return { data };
      }
    }
    if (!keepOnFail) chrome.tabs.remove(tab.id).catch(() => {});
    return { error: `文章页没有正常显示（可能出现了微信的验证）。${keepOnFail ? "那个标签页留着没关，可以在里面点“同步到官网”书签。" : "可以打开这篇文章，点“同步到官网”书签。"}` };
  } catch (e) {
    chrome.tabs.remove(tab.id).catch(() => {});
    return { error: `没能读取文章：${e.message}` };
  }
}

// ---------- one check ----------
async function backendTab() {
  const tabs = await chrome.tabs.query({ url: BACKEND });
  return tabs.find((t) => /[?&]token=\d+/.test(t.url || ""));
}

async function readSends(tabId, begin) {
  let res;
  try {
    res = await chrome.tabs.sendMessage(tabId, { type: "read-list", begin, count: SENDS_PER_PAGE });
  } catch {
    throw new Error("请刷新一下公众号后台页面再试（扩展装好之前打开的页面读不到）。");
  }
  if (!res || res.error) throw new Error(res?.error || "没有读到发表记录。");
  return res;
}

let busy = false; // one check at a time in this worker; runningSince covers a restarted worker

async function run(tabId, opts = {}) {
  if (busy) return { skipped: "running" };
  busy = true;
  try {
    return await check(tabId, opts);
  } finally {
    busy = false;
  }
}

async function check(tabId, { reason = "page", force = false, dryRun = false, login = "" } = {}) {
  const st = await load("token", "lastRun", "runningSince", "lastLogin", "handled", "reports");
  const newLogin = Boolean(login) && login !== st.lastLogin;
  if (st.runningSince && Date.now() - st.runningSince < 10 * 60 * 1000) return { skipped: "running" };
  if (!force && !newLogin && Date.now() - (st.lastRun || 0) < GAP_MS) return { skipped: "recent" };
  if (!st.token) {
    notify("AWDPI 公众号同步还没有设置", "点浏览器工具栏上的 AWDPI 图标，输入团队密码。");
    return { skipped: "setup" };
  }
  await save({ runningSince: Date.now(), lastRun: Date.now(), ...(login ? { lastLogin: login } : {}) });
  const handled = st.handled || {};
  const report = { at: Date.now(), reason, dryRun, checked: 0, done: [], held: [], failed: [], error: "" };
  try {
    // 1. The newest sends, until we reach one the website already has.
    const items = [];
    let allowed = null;
    let newestKnown = 0;
    for (let p = 0; p < (dryRun ? 1 : MAX_PAGES); p++) {
      const page = await readSends(tabId, p * SENDS_PER_PAGE);
      const articles = page.items.filter((x) => !x.deleted && !x.kind && x.link && !/tempkey=/.test(x.link));
      const usable = articles
        .filter((x) => x.title && /^\d{9,11}$/.test(x.ct))
        .map((x) => ({ ...x, key: keyOf(x) }))
        .filter((x) => x.key);
      // Articles listed but none recognised: the list format changed. Say so instead of "没有新文章".
      if (articles.length && !usable.length && !items.length) {
        throw new Error(`读到了 ${articles.length} 篇文章，但认不出文章编号或发布时间，公众号后台可能改版了。请先用书签同步，并告诉网站管理员。`);
      }
      if (usable.length) {
        const k = await api("/ext/known", { items: usable.map(({ key, title, ct }) => ({ key, title, ct })) });
        allowed = k.allowed?.length ? k.allowed : allowed;
        const known = new Set(k.known || []);
        for (const x of usable) {
          x.known = known.has(x.key);
          if (x.known) newestKnown = Math.max(newestKnown, Number(x.ct));
        }
        items.push(...usable);
        if (known.size) break;
      }
      if (page.sends < SENDS_PER_PAGE) break;
    }
    const ours = items.filter((x) => !allowed || allowed.includes(x.key.split("-")[0]));
    report.checked = ours.length;
    if (items.length && !ours.length) throw new Error("现在登录的不是 AWDPI 的公众号，没有同步。");

    // Articles that went on the website after being held for review.
    for (const x of ours) if (x.known && handled[x.key]?.state === "held") handled[x.key].state = "reviewed";

    // 2. What to read: not on the website, not older than the newest article it has, not older than 60 days.
    let todo;
    if (dryRun) {
      todo = ours.slice(0, 1);
    } else {
      const floor = Math.max(newestKnown, (Date.now() - days(WINDOW_DAYS)) / 1000);
      todo = ours.filter((x) => {
        if (x.known || Number(x.ct) < floor) return false;
        const h = handled[x.key];
        if (!h) return true;
        if (h.state === "held") return Date.now() - h.at > days(REVIEW_DAYS);
        if (h.state === "failed") return (h.tries || 0) < MAX_TRIES;
        return false;
      }).sort((a, b) => Number(a.ct) - Number(b.ct)).slice(0, MAX_PER_RUN);
    }

    // 3. Read each one and send it to the form.
    for (const x of todo) {
      const prev = handled[x.key] || {};
      const got = await capture(x.link, !prev.tries);
      if (got.error) {
        report.failed.push({ title: x.title, why: got.error });
        if (!dryRun) handled[x.key] = { state: "failed", at: Date.now(), title: x.title, tries: (prev.tries || 0) + 1, why: got.error };
        continue;
      }
      const r = await api("/ext/submit", { article: got.data, dryRun, reprint: Boolean(x.reprint) });
      if (r.state === "queued" || r.state === "waiting") {
        report.done.push({ title: x.title, status: ENDPOINT + r.status, url: r.url, category: r.category, waiting: r.state === "waiting" });
        if (!dryRun) handled[x.key] = { state: "published", at: Date.now(), title: x.title, status: ENDPOINT + r.status, url: r.url };
      } else if (r.state === "held") {
        report.held.push({ title: x.title, review: ENDPOINT + r.review, why: r.why });
        if (!dryRun) handled[x.key] = { state: "held", at: Date.now(), title: x.title, review: ENDPOINT + r.review, why: r.why };
      } else if (r.state === "exists") {
        if (!dryRun) handled[x.key] = { state: "exists", at: Date.now(), title: x.title, url: r.url };
      } else {
        const why = r.message || "同步表单没有接受这篇文章。";
        report.failed.push({ title: x.title, why });
        if (!dryRun) handled[x.key] = { state: "failed", at: Date.now(), title: x.title, tries: (prev.tries || 0) + 1, why };
      }
    }
  } catch (e) {
    report.error = e.message;
  } finally {
    // Forget what is long past; keep the last 15 checks for the popup.
    for (const [k, h] of Object.entries(handled)) if (Date.now() - h.at > days(120)) delete handled[k];
    const reports = [report, ...(st.reports || [])].slice(0, 15);
    await save({ handled, reports, runningSince: 0 });
    await badge();
  }
  tell(report, newLogin || reason === "manual" || dryRun);
  return { report };
}

// ---------- telling the editor ----------
function notify(title, message) {
  chrome.notifications.create(`awdpi-${Date.now()}`, {
    type: "basic", iconUrl: "icon128.png", title, message: message.slice(0, 300), priority: 1,
  });
}

function tell(r, evenIfNothing) {
  const titles = (list) => list.map((x) => `《${x.title}》`).join("、");
  if (r.dryRun) {
    if (r.done.length) return notify("试运行已开始", `${titles(r.done)} 正在导入测试，不会发布。点开扩展可以看进度。`);
    if (r.held.length) return notify("试运行：这篇会先等核对", `${titles(r.held)}：${r.held[0].why}`);
    return notify("试运行没有成功", r.error || r.failed[0]?.why || "没有读到文章。");
  }
  if (r.error) {
    if (evenIfNothing || !/登录已失效/.test(r.error)) notify("公众号同步没有完成", r.error);
    return undefined;
  }
  const parts = [];
  if (r.done.length) parts.push(`已提交 ${r.done.length} 篇，大约 2 分钟后出现在官网：${titles(r.done)}`);
  if (r.held.length) parts.push(`${r.held.length} 篇需要核对后再发布（可能是转载）：${titles(r.held)}`);
  if (r.failed.length) parts.push(`${r.failed.length} 篇没能读取：${titles(r.failed)}`);
  if (parts.length) return notify(r.done.length ? "已同步到 AWDPI 官网" : "公众号同步：有文章需要处理", parts.join("\n"));
  if (evenIfNothing) notify("公众号同步：没有新文章", `检查了最近的 ${r.checked} 篇，没有需要同步的新文章。`);
  return undefined;
}

async function badge() {
  const { handled = {} } = await load("handled");
  const n = Object.values(handled).filter((h) => h.state === "held" && Date.now() - h.at < days(REVIEW_DAYS)).length;
  await chrome.action.setBadgeBackgroundColor({ color: "#ff6e4f" });
  await chrome.action.setBadgeText({ text: n ? String(n) : "" });
}

// ---------- events ----------
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === "backend-open" && sender.tab?.id) {
    run(sender.tab.id, { reason: "page", login: msg.login }).catch(() => {});
    return undefined;
  }
  if (msg?.type === "login") {
    api("/ext/login", { password: String(msg.password || "") })
      .then(async (d) => {
        if (!d.token) throw new Error(d.error || "团队密码不对。");
        await save({ token: d.token });
        const tab = await backendTab();
        if (tab) run(tab.id, { reason: "manual", force: true }).catch(() => {});
        reply({ ok: true });
      })
      .catch((e) => reply({ error: e.message }));
    return true;
  }
  if (msg?.type === "logout") {
    save({ token: "" }).then(() => reply({ ok: true }));
    return true;
  }
  if (msg?.type === "run") {
    backendTab().then((tab) => {
      if (!tab) return reply({ error: "请先在 Chrome 里打开公众号后台（mp.weixin.qq.com）并扫码登录。" });
      run(tab.id, { reason: "manual", force: true, dryRun: Boolean(msg.dryRun) }).then(reply, (e) => reply({ error: e.message }));
      return undefined;
    });
    return true;
  }
  return undefined;
});

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== "recheck") return;
  const tab = await backendTab();
  if (tab) run(tab.id, { reason: "timer" }).catch(() => {});
});

chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id);
  chrome.tabs.create({ url: chrome.runtime.getURL("popup.html?tab=1") });
});

const setup = () => {
  chrome.alarms.create("recheck", { periodInMinutes: 5 });
  save({ runningSince: 0 });
  badge();
};
chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);
