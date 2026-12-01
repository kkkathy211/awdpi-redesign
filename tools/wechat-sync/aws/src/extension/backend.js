// AWDPI 公众号同步: runs on 公众号后台 pages (mp.weixin.qq.com/cgi-bin/...).
// Tells the extension that the backend is open, and reads the 发表记录 list when the extension asks. The request is
// the one the backend's own 发表记录 page makes, with the editor's own login (same origin); the WeChat login itself is
// never passed on. Only titles, times and article links go to the extension.
(() => {
  const token = new URLSearchParams(location.search).get("token");
  if (!token) return; // the login page

  const decode = (s) => {
    const t = document.createElement("textarea");
    t.innerHTML = s;
    return t.value;
  };
  // Parts of the answer are JSON inside a string, sometimes HTML-escaped.
  const parse = (v) => {
    if (typeof v !== "string") return v;
    try {
      return JSON.parse(v);
    } catch {
      return JSON.parse(decode(v));
    }
  };
  const articlesOf = (info) => {
    if (Array.isArray(info.appmsgex) && info.appmsgex.length) return info.appmsgex; // 群发
    if (Array.isArray(info.appmsg_info)) return info.appmsg_info; // 发布
    if (Array.isArray(info.appmsg_info?.appmsgex)) return info.appmsg_info.appmsgex;
    return [];
  };

  // One page of 发表记录, newest first. `count` is the number of sends (群发); one send can hold several articles.
  async function readList(begin, count) {
    const u = new URL("/cgi-bin/appmsgpublish", location.origin);
    const q = { sub: "list", search_field: "null", begin, count, type: "101_1", token, lang: "zh_CN", f: "json", ajax: "1" };
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, String(v));
    const r = await fetch(u, { credentials: "same-origin", headers: { Accept: "application/json" } });
    if (!r.ok) throw new Error(`公众号后台返回 HTTP ${r.status}`);
    let data;
    try {
      data = await r.json();
    } catch {
      throw new Error("公众号后台的登录已失效，请重新扫码登录。");
    }
    const code = data.base_resp?.ret ?? data.ret;
    if (code !== undefined && Number(code) !== 0) {
      throw new Error(Number(code) === 200003 ? "公众号后台的登录已失效，请重新扫码登录。" : `公众号后台返回错误码 ${code}`);
    }
    const page = parse(data.publish_page ?? data);
    if (!Array.isArray(page?.publish_list)) throw new Error("没有读到发表记录，公众号后台可能改版了。请先用书签同步，并告诉网站管理员。");
    const items = [];
    for (const send of page.publish_list) {
      let info;
      try {
        info = parse(send.publish_info ?? send);
      } catch {
        continue;
      }
      const sent = info.sent_info?.time ?? send.sent_info?.time ?? send.publish_time;
      for (const a of articlesOf(info)) {
        let link = decode(String(a.link ?? a.url ?? a.content_url ?? "")).trim();
        try {
          link = link ? new URL(link, location.origin).href : "";
        } catch {
          // keep it as it is
        }
        items.push({
          title: decode(String(a.title ?? "")).trim(),
          link,
          ct: String(sent ?? a.create_time ?? ""),
          mid: String(a.appmsgid ?? ""),
          idx: String(a.itemidx ?? ""),
          deleted: Boolean(a.is_deleted || info.is_deleted),
        });
      }
    }
    return { items, sends: page.publish_list.length };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type !== "read-list") return undefined;
    readList(msg.begin || 0, msg.count || 10).then(reply, (e) => reply({ error: e.message }));
    return true; // answer comes later
  });

  // A short fingerprint of this login (not the login itself), so the extension can tell a fresh login and report
  // "没有新文章" once per login instead of on every page.
  crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)).then((h) => {
    const login = Array.from(new Uint8Array(h).slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
    chrome.runtime.sendMessage({ type: "backend-open", login }).catch(() => {});
  });
})();
