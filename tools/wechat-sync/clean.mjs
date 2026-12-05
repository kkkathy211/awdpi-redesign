// Makes an imported WeChat article read like a page of the website rather than a copy of the WeChat post.
// Usage: node clean.mjs <story file> [<story file> ...]   (content/stories/<slug>.html or content/stories-en/<slug>.html)
//        add --dry to only print what would change.
//
// What it does, in this order:
// 1. Takes out what only works inside WeChat: "follow us" banners, the contact panel with every platform's account
//    name, WeChat QR codes (the official account, a person, a group), "like / share / 在看" calls, "阅读原文",
//    lists of earlier articles. Which lines count is in clean-rules.json, so the editors can add to it.
//    QR codes are told apart by reading them (qr.mjs): codes for a sign-up form, Zoom or tickets are content and stay.
// 2. Lifts the credits (文 / 编辑 / 排版 / 审核 ...) out of the text into the front matter, where the page shows them.
// 3. Drops the text styling WeChat's editors add to every paragraph (font, size, line height, letter spacing, grey
//    text, justified text), so the website's own type is used. Coloured words and tinted boxes keep their meaning
//    but take the nearest brand colour. Layout (columns, widths, pictures, borders) is left alone.
// 4. Writes `web: true` into the front matter: the article page then uses the web layout (layouts/stories/single.html).
//
// Running it twice does nothing more the second time.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as cheerio from "cheerio";
import { readQr, qrKind } from "./qr.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const rules = JSON.parse(fs.readFileSync(path.join(here, "clean-rules.json"), "utf8"));
const re = (list) => new RegExp(list.join("|"), "i");
const BOILER = re(rules.boilerplate);
const BOILER_SHORT = re(rules.shortBoilerplate);
const BOILER_PARA = re(rules.paragraphBoilerplate);
// dropPhrases are clauses; sentencePhrases take the whole sentence they are in
const PHRASE = re([...rules.dropPhrases, ...rules.sentencePhrases.map((p) => `[^。！!？?；;\\n]*(?:${p})[^。！!？?；;\\n]*[。！!？?；;~～]*`)]);
const CONTACT = re(rules.contactHeadings);
const NEIGHBOUR = re(rules.listNeighbours);
const BOILER_START = re(rules.listStarts);
const QR_HINT = new RegExp(rules.qrHint, "i");
const KEEP = new RegExp(rules.keepIf, "i");
const KEEP_ALWAYS = new RegExp(rules.keepAlways, "i");
const TEMPLATE = new RegExp(`/media/stories/shared/(${Object.keys(rules.templateImages).join("|")})\\.`);
// A role is one of creditRoles, or several joined ("封面&排版", "Cover & layout", "Written and typeset by").
const TOKENS = [...rules.creditRoles].sort((x, y) => y.length - x.length).map((r) => r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
const ROLE = `(?:(?:written|edited|designed|translated|typeset|proofread|reviewed)\\s+)?(?:by\\s+)?(?:${TOKENS})(?:\\s*(?:&|＆|、|和|与|及|and|/)\\s*(?:${TOKENS}))*(?:\\s+by)?`;
const SEP = "(?:\\s*[｜|:：丨]\\s*|\\s+I\\s+)"; // "撰稿 I 王莹": some editors typed a capital I for the bar
const NEXT = `(?=$|[\\s,，;；]+${ROLE}${SEP})`;
const CREDIT_LINE = new RegExp(`^\\s*(?:${ROLE}${SEP}[^｜|:：丨]{1,60}?\\s*${NEXT})+\\s*$`, "i");
const CREDIT_PART = new RegExp(`(${ROLE})${SEP}([^｜|:：丨]+?)\\s*${NEXT}`, "gi");


// ---------- small helpers ----------
const textOf = ($el) => $el.text().replace(/[\s ​﻿]+/g, " ").trim();

function styleMap(style) {
  const out = [];
  for (const d of String(style || "").split(";")) {
    const i = d.indexOf(":");
    if (i < 0) continue;
    const prop = d.slice(0, i).trim().toLowerCase();
    const value = d.slice(i + 1).trim();
    if (prop) out.push([prop, value]);
  }
  return out;
}
const styleString = (pairs) => pairs.map(([p, v]) => `${p}: ${v}`).join("; ");

function parseColour(v) {
  const s = String(v).toLowerCase().replace(/!important/, "").trim();
  let r, g, b, a = 1, m;
  if ((m = s.match(/^#([0-9a-f]{3})$/))) [r, g, b] = [...m[1]].map((c) => parseInt(c + c, 16));
  else if ((m = s.match(/^#([0-9a-f]{6})/))) [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  else if ((m = s.match(/^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?/))) [r, g, b, a] = [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  else if (s === "white") [r, g, b] = [255, 255, 255];
  else if (s === "black") [r, g, b] = [0, 0, 0];
  else return null;
  const R = r / 255, G = g / 255, B = b / 255, max = Math.max(R, G, B), min = Math.min(R, G, B), l = (max + min) / 2;
  const d = max - min, sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d) h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return { h: (h * 60 + 360) % 360, s: sat, l, a };
}

// The four brand colours (static/css/style.css): text uses the dark shade, boxes the tint.
function brand(h) {
  if (h >= 345 || h < 15) return "red";
  if (h < 38) return "orange";
  if (h < 70) return "yellow";
  if (h >= 180 && h < 290) return "pink"; // the VI blue
  return null; // greens and purples keep their own colour
}

// ---------- the clean-up of one article ----------
// Also used by import.mjs on each article it brings in: cleanStory(file, { repo }) — repo is the site checkout whose
// static/ holds the article's pictures.
export async function cleanStory(file, { dry = false, repo: root = repo } = {}) {
  return clean(file, dry, root);
}

async function clean(file, dry, repo) {
  const raw = fs.readFileSync(file, "utf8");
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) throw new Error(`${file}: no front matter`);
  let front = m[1];
  const en = /stories-en/.test(file);
  const $ = cheerio.load(`<div id="art-root">${raw.slice(m[0].length)}</div>`, null, false);
  const root = $("#art-root");
  const log = { file: path.relative(repo, file), removed: [], qrKept: [], credits: [] };
  const touched = new Set(); // containers that lost something; emptied ones go too

  const drop = (el, why) => {
    const $el = $(el);
    if (!$el.closest("#art-root").length) return;
    log.removed.push(`${why}: ${textOf($el).slice(0, 60) || $el.find("img").attr("src") || ""}`);
    const parent = $el.parent();
    $el.remove();
    if (parent.length) touched.add(parent[0]);
  };

  // 0. The bookmarklet adds the article's picture list (picture_page_info_list) at the end, for picture posts. For
  // ordinary articles WeChat fills that list too, so every picture showed a second time below the article. When most
  // pictures of that appended run already appear above, the run is a repeat and goes.
  {
    const run = [];
    for (let el = root.children().last(); el.length; el = el.prev()) {
      if (el.is("p") && el.children().length === 1 && el.children("img").length && !textOf(el)) run.unshift(el);
      else break;
    }
    if (run.length >= 2) {
      const before = root.clone();
      before.children().slice(-run.length).remove();
      const earlier = new Set(before.find("img").map((_, i) => $(i).attr("src")).get());
      const seen = run.filter((p) => earlier.has(p.find("img").attr("src"))).length;
      if (seen / run.length >= 0.7) {
        for (const p of run) p.remove();
        log.removed.push(`repeated pictures at the end: ${run.length}`);
      }
    }
  }

  // The length limits in clean-rules.json count Chinese characters; the same line in English (content/stories-en/)
  // runs about twice as long.
  const per = en ? 2 : 1;
  const lim = (k) => rules[k] * per;

  // Text blocks: the innermost elements that hold a line of text of their own.
  const blocks = () => root.find("p, h1, h2, h3, h4, h5, h6, li, section, div, blockquote").filter((_, el) => {
    const $el = $(el);
    if (!textOf($el)) return false;
    return !$el.find("p, h1, h2, h3, h4, h5, h6, li, section, div, blockquote").filter((_, c) => textOf($(c))).length;
  }).toArray();

  // The short "scan the code below" line just before a WeChat code that is being taken out.
  const dropHint = (el) => {
    const all = root.find("*").toArray();
    const at = all.indexOf(el);
    const before = blocks().filter((b) => all.indexOf(b) < at);
    for (let i = 0; i < 2 && before.length; i++) { // the line itself, and one more ("请备注姓名", "或扫描以下二维码")
      const hint = before.pop();
      // only when nothing but text stands between the line and the code: a picture in between (another code,
      // say) means the line is about that picture
      if (all.slice(all.indexOf(hint) + 1, at).some((n) => n.tagName === "img" && !$(hint).find(n).length)) return;
      const t = textOf($(hint));
      if (t.length > lim("maxShortLength") || !QR_HINT.test(t) || KEEP.test(t) || KEEP_ALWAYS.test(t)) return;
      drop(hint, "line about the WeChat code");
    }
  };

  // 0b. e-mail addresses: the articles came through the old site, whose Cloudflare hid every address behind
  // "[email protected]" and a /cdn-cgi/ link that does nothing here. The address is in data-cfemail (XOR with the first
  // byte), so put it back as an ordinary mailto link.
  const cf = (hex) => { const k = parseInt(hex.slice(0, 2), 16); let out = ""; for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ k); return out; };
  root.find("[data-cfemail]").each((_, el) => {
    const mail = cf($(el).attr("data-cfemail"));
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(mail)) return;
    const $a = $(el).is("a") ? $(el) : $(el).closest("a");
    const link = $("<a>").attr("href", `mailto:${mail}`).text(mail);
    const target = $a.length && $a.attr("href")?.includes("/cdn-cgi/") ? $a : $(el);
    const before = target[0].prev;
    if (before?.type === "text" && /[A-Za-z]$/.test(before.data)) before.data += " "; // "contact" + address, in English
    target.replaceWith(link);
    log.removed.push(`hidden e-mail restored: ${mail}`);
  });
  root.find("a[href*='/cdn-cgi/l/email-protection#']").each((_, el) => {
    const mail = cf($(el).attr("href").split("#")[1] || "");
    if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(mail)) $(el).attr("href", `mailto:${mail}`);
  });

  // 1b0. clauses and sentences that only work inside WeChat: pointers to its "阅读原文" button ("或点击文末“阅读原文”
  // 登记信息"; the importer does not carry that link over, so it leads nowhere), "点击在看", "请关注本公众号后续推文".
  // Only the clause or sentence goes (dropPhrases, sentencePhrases); the rest of the line stays. A line left with no
  // words goes too.
  const cut = (t) => t.replace(new RegExp(PHRASE.source, "gi"), "").replace(/[（(]\s*[)）]/g, "");
  for (const el of blocks()) {
    const $el = $(el);
    const was = textOf($el);
    if (!PHRASE.test(was) || KEEP_ALWAYS.test(was)) continue;
    for (const node of $el.find("*").addBack().contents().toArray()) if (node.type === "text" && PHRASE.test(node.data)) node.data = cut(node.data);
    // the clause was split over several styled pieces: keep the words, lose the styling of this one line
    const flat = (t) => t.replace(/\s+/g, "");
    if (flat(textOf($el)) !== flat(cut(was)) && !$el.find("a, img").length) $el.text(cut(was).trim());
    if (!/[\p{L}\p{N}]/u.test(textOf($el)) && !$el.find("img").length) drop(el, "phrase");
    else log.removed.push(`phrase: ${was.slice(0, 60)}`);
  }

  // 1b. lines that only make sense inside WeChat. A "联系我们" heading goes only when the line under it goes too
  // (our own accounts); a partner's contact heading stays.
  {
    const list = blocks();
    const gone = list.map((el) => {
      const t = textOf($(el));
      // keepIf protects only against the loose short-line rules ("扫码报名" is content); the other rules name
      // WeChat itself, so a line they match goes even when it mentions a sign-up
      if (KEEP_ALWAYS.test(t)) return false;
      return (t.length <= lim("maxLineLength") && BOILER.test(t)) || (t.length <= lim("maxParagraphLength") && BOILER_PARA.test(t))
        || (t.length <= lim("maxShortLength") && BOILER_SHORT.test(t) && !KEEP.test(t));
    });
    // an e-mail or website line inside our account list goes with it; on its own it is a contact the reader needs
    for (let pass = 0; pass < 2; pass++) list.forEach((el, i) => {
      if (!gone[i] && NEIGHBOUR.test(textOf($(el))) && (gone[i - 1] || gone[i + 1])) gone[i] = true;
    });
    list.forEach((el, i) => {
      if (gone[i] || (CONTACT.test(textOf($(el))) && (i + 1 >= list.length || gone[i + 1]))) drop(el, "wechat line");
    });
  }

  // 1c. "往期回顾" and similar: the heading and the list of links after it
  for (const el of blocks()) {
    const $el = $(el);
    if (!$el.closest("#art-root").length) continue;
    const t = textOf($el);
    if (t.length > 40 * per || !BOILER_START.test(t)) continue;
    // what follows it, up the tree: blocks holding links to WeChat articles (or empty space between them). The heading
    // goes only when such links follow, so "往期活动" above photos of past events stays.
    const wx = ($n) => $n.find("a[href*='mp.weixin.qq.com']").length + ($n.is("a[href*='mp.weixin.qq.com']") ? 1 : 0);
    let node = $el;
    while (node.parent().length && !node.parent().is(root) && !node.next().length) node = node.parent();
    const run = [];
    for (let next = node.next(); next.length; next = next.next()) {
      if (wx(next)) run.push(next);
      else if (!textOf(next) && !next.find("img, video, iframe").length) run.push(next);
      else break;
    }
    if (!run.some(wx) && !wx($el)) continue;
    drop(el, "list heading");
    for (const n of run) drop(n[0], "earlier articles");
  }

  // 1a. credits (after the WeChat-only lines are gone, so "the end" is the end of the article itself): lines like "撰稿｜张三 排版｜李四" near the start or the end of the article. A role that comes three
  // times or more ("作者：… 译者：…" under each book of a reading list) is part of the text, not the credits.
  const credits = [];
  {
    const list = blocks();
    const sizes = list.map((el) => textOf($(el)).length);
    const total = sizes.reduce((a, b) => a + b, 0) || 1;
    const found = [];
    let before = 0;
    list.forEach((el, i) => {
      const t = textOf($(el));
      const at = before / total, after = (total - before - sizes[i]) / total;
      before += sizes[i];
      if (t.length > 90 * per || !CREDIT_LINE.test(t)) return;
      found.push({ el, near: at <= 0.15 || after <= 0.35, parts: [...t.matchAll(CREDIT_PART)].map((m) => [m[1].trim(), m[2].trim()]) });
    });
    const count = new Map();
    for (const f of found) for (const [r] of f.parts) count.set(r.toLowerCase(), (count.get(r.toLowerCase()) || 0) + 1);
    for (const f of found) {
      if (!f.near || f.parts.some(([r]) => count.get(r.toLowerCase()) >= 3)) continue;
      credits.push(...f.parts);
      drop(f.el, "credits");
    }
  }

  // 1d. the template pictures every article carries (follow banners, the contact panel, logos)
  for (const el of root.find("img").toArray()) {
    if (!TEMPLATE.test($(el).attr("src") || "")) continue;
    let target = $(el);
    while (target.parent().length && !target.parent().is(root) && target.parent().children().length === 1 && !textOf(target.parent())) target = target.parent();
    dropHint(target[0]);
    drop(target[0], "template picture");
  }
  for (const el of root.find("[style*='url(']").toArray()) {
    if (TEMPLATE.test($(el).attr("style"))) drop(el, "template picture");
  }

  // 1e. QR codes
  const imgs = root.find("img").toArray();
  for (const el of imgs) {
    const src = $(el).attr("src") || "";
    if (!src.startsWith("/media/")) continue;
    const qr = await readQr(path.join(repo, "static", src));
    if (!qr) continue;
    if (qrKind(qr.data) === "wechat") {
      // the picture and the box it sits in, when that box holds nothing else
      let target = $(el);
      while (target.parent().length && !target.parent().is(root) && target.parent().children().length === 1 && !textOf(target.parent())) target = target.parent();
      dropHint(target[0]);
      drop(target[0], `wechat QR ${qr.data}`);
    } else {
      $(el).addClass("art-qr");
      log.qrKept.push(qr.data);
    }
  }
  // the same for QR codes drawn as a background picture
  for (const el of root.find("[style*='url(']").toArray()) {
    const u = ($(el).attr("style").match(/url\((?:&quot;|["'])?(\/media\/[^"')&]+)/) || [])[1];
    if (!u) continue;
    const qr = await readQr(path.join(repo, "static", u));
    if (qr && qrKind(qr.data) === "wechat") drop(el, `wechat QR ${qr.data}`);
  }

  // 1f. boxes that held only removed lines: take the rest of the box (its icons, flowers, dividers) with them.
  // Walks up as long as the box has no text of its own left and at most a few pictures.
  for (const start of touched) {
    let node = $(start);
    let last = null;
    while (node.length && !node.is(root) && node.closest("#art-root").length) {
      if (textOf(node) || node.find("img.art-qr").length || node.find("img").length > rules.maxPicturesInEmptiedBox) break;
      // the article's own pictures stay (a photo whose caption was a credit line, a poster), unless they are cards
      // linking to other WeChat articles
      const own = node.find("img").filter((_, i) => !/\/media\/stories\/shared\//.test($(i).attr("src") || "") && !$(i).closest("a[href*='mp.weixin.qq.com']").length);
      if (own.length) break;
      last = node;
      node = node.parent();
    }
    if (last) drop(last[0], "emptied box");
  }

  // 2. empty paragraphs used as spacers. Two kinds of article:
  //  - most paragraphs carry "margin: 0" (秀米 and older posts): lines sit tight and an empty line marks a new paragraph
  //    or the end of a stanza. Those empty lines are the paragraph breaks, so they stay, as one even gap
  //    (p.art-gap); a run of them becomes one gap, and gaps at the start or end of the article go.
  //  - otherwise the page's own paragraph spacing does the job and the empty lines go.
  const isSpacer = ($el) => !textOf($el) && !$el.find("img, svg, iframe, video, a.art-media").length
    && !/background|border(-(top|bottom|left|right|width|style|color))?\s*:/.test($el.attr("style") || "");
  const filled = root.find("p").filter((_, el) => !!textOf($(el)));
  const tight = filled.filter((_, el) => /(^|;)\s*margin(-bottom)?\s*:\s*0(px)?\s*(;|$|0)/.test($(el).attr("style") || "")).length > filled.length / 2;
  root.find("p").each((_, el) => {
    const $el = $(el);
    if (!isSpacer($el)) return;
    if (tight) $el.empty().removeAttr("style").attr("class", "art-gap");
    else $el.remove();
  });
  if (tight) {
    // what the reader sees, in order: gaps, and pieces of content (text, pictures)
    const seq = [];
    root.find("*").each((_, el) => {
      const $el = $(el);
      if ($el.is("p.art-gap")) seq.push({ gap: true, el });
      else if ($el.is("img, video, iframe") || $el.contents().toArray().some((n) => n.type === "text" && n.data.trim())) seq.push({ gap: false, el });
    });
    const lastContent = seq.map((t) => t.gap).lastIndexOf(false);
    seq.forEach((t, i) => {
      if (t.gap && (i === 0 || seq[i - 1].gap || i > lastContent)) $(t.el).remove(); // leading, repeated or trailing
    });
  }

  // 3. styling
  let restyled = 0;
  root.find("[style]").each((_, el) => {
    const $el = $(el);
    const before = $el.attr("style");
    const own = textOf($el);
    const keep = [];
    for (let [prop, value] of styleMap(before)) {
      const v = value.replace(/\s*!important/i, "");
      if (rules.dropStyles.includes(prop) || prop.startsWith("-webkit-") || prop.startsWith("mso-")) continue;
      if (prop === "font-weight" && /^(normal|400|inherit)$/.test(v)) continue;
      if (prop === "font-style" && /^(normal|inherit)$/.test(v)) continue;
      if (prop === "text-align" && (v === "justify" || (v === "center" && own.length > rules.centreMaxLength && !$el.find("img").length))) continue;
      if (prop === "font-size") {
        const px = parseFloat(v) * (/em$/.test(v) ? 16 : /pt$/.test(v) ? 4 / 3 : 1);
        if (!px || /%$/.test(v)) continue;
        if (px < 13) value = "14px";
        else if (px <= 17.5) continue;
        else if (px <= 22) value = "21px";
        else value = "26px";
      }
      if (prop === "color") {
        const c = parseColour(v);
        if (!c) continue;
        if (c.s < 0.18 && c.l < 0.62) continue; // ordinary dark or grey text: use the page's ink
        if (c.l < 0.75) {
          const b = brand(c.h);
          if (b && c.s >= 0.18) value = `var(--${b}-d)`;
        }
      }
      if ((prop === "background-color" || (prop === "background" && !/url\(/.test(v))) && v) {
        const c = parseColour(v);
        if (c && c.l > 0.86 && c.s > 0.2) {
          const b = brand(c.h);
          if (b) value = `var(--${b}-t)`;
        }
      }
      keep.push([prop, value]);
    }
    const after = styleString(keep);
    if (after !== before) restyled++;
    if (after) $el.attr("style", after);
    else $el.removeAttr("style");
  });
  // the Hugo template rewrites /media/ in style attributes; keep the quotes it expects
  let body = root.html().replace(/url\("(\/media\/[^"]+)"\)/g, "url(&quot;$1&quot;)").trim();

  // 4. front matter
  const set = (key, value) => {
    const line = `${key}: ${value}`;
    front = new RegExp(`^${key}:.*$`, "m").test(front) ? front.replace(new RegExp(`^${key}:.*$`, "m"), line) : `${front}\n${line}`;
  };
  if (credits.length) {
    log.credits = credits.map(([r, n]) => `${r}：${n}`);
    // a second run adds to the credits found before
    let had = [];
    try { had = JSON.parse((front.match(/^credits:\s*(\[.*\])$/m) || [])[1] || "[]"); } catch { had = []; }
    const all = [...had, ...credits.map(([role, name]) => ({ role, name }))]
      .filter((c, i, a) => a.findIndex((d) => d.role === c.role && d.name === c.name) === i);
    set("credits", JSON.stringify(all));
  }
  set("web", "true");
  log.restyled = restyled;
  if (!dry) fs.writeFileSync(file, `---\n${front}\n---\n${body}\n`);
  return log;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const dry = process.argv.includes("--dry");
  // a few articles at a time: reading pictures for QR codes is most of the work
  const queue = [...files];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const f = queue.shift();
      const log = await clean(path.resolve(f), dry, repo);
      console.log(JSON.stringify(log, null, 1));
    }
  }));
}
