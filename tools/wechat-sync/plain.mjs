// Takes the WeChat editor's layout out of an article, so it reads like an article of the website and not a WeChat post.
// Usage: node plain.mjs [--dry] <story file> [<story file> ...]   (content/stories/<slug>.html or content/stories-en/<slug>.html)
//
// Articles made in 秀米 / 135 / the WeChat editor are hundreds of nested boxes, each with its own colours, sizes,
// offsets and decorations. This keeps what the text means and drops how it was dressed:
//   paragraphs                     → <p>, with bold, italics and links kept
//   coloured or bold short lines   → <h2> subheadings ("01 Part" badges in front of them are dropped)
//   small or grey text under a picture → its caption (<figure><figcaption>)
//   pictures side by side          → one picture group
//   bold coloured sentences        → pull quotes (<blockquote class="art-pull">)
//   a short passage in a tinted box → one note box (<aside class="art-box">); a whole article in a box is plain text
//   lists and tables               → plain lists and tables
//   icons, dividers, stickers, decorative SVG and animations → removed
// What counts as what is in plain-rules.json. Every style attribute goes; the website's stylesheet decides the look.
// Writes `plain: true` into the front matter; an article with it is left alone, so running it twice changes nothing.
// The original is in git: to redo an article, check it out again and run clean.mjs, then this.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import * as cheerio from "cheerio";

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultRepo = path.resolve(here, "../..");
const sharp = createRequire(import.meta.url)("sharp");
const rules = JSON.parse(fs.readFileSync(path.join(here, "plain-rules.json"), "utf8"));
const HEAD_END = new RegExp(rules.headingEndings);
const BADGE = new RegExp(rules.numberBadge, "i");
const CAP_START = new RegExp(rules.captionStarts, "i");
const CAP_STRIP = new RegExp(rules.captionStrip);
const END = new RegExp(rules.endMark, "i");
const HINT = new RegExp(rules.wechatHints, "i");
const LABEL = new RegExp(rules.labelLine, "i");
const WECHAT_WIDTH = 677; // the width WeChat lays an article out in, which the editors' pixel sizes refer to

const BLOCK = new Set(["p", "section", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "figure", "figcaption", "ul", "ol", "table", "pre", "center", "header", "footer", "article", "hr", "dl", "dt", "dd", "address"]);
const INLINE_KEEP = { strong: "strong", b: "strong", em: "em", i: "em", a: "a", sup: "sup", sub: "sub", br: "br", u: null, span: null, font: null, code: null, small: null, big: null, mark: null, label: null, s: null, del: null, ins: null, abbr: null, time: null, cite: "em", q: null };
// how long a line looks: a Chinese character counts 1, a Latin letter or digit half
const W = (t) => { let n = 0; for (const ch of t) n += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 1 : 0.5; return n; };
const clean = (t) => t.replace(/[​-‍﻿]/g, "").replace(/[\s 　]+/g, " ").trim();

// ---------- styles ----------
function styleOf(el) {
  const out = {};
  for (const d of String(el.attribs?.style || "").split(";")) {
    const i = d.indexOf(":");
    if (i > 0) out[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).replace(/!important/g, "").trim();
  }
  return out;
}
function colour(v) {
  const s = String(v || "").toLowerCase().trim();
  if (!s || s === "inherit" || s === "initial" || s === "transparent" || s === "currentcolor") return null;
  const tok = s.match(/^var\(--([a-z]+)(-[a-z])?\)/); // brand tokens written by clean.mjs
  if (tok) return { s: 0.8, l: tok[2] === "-t" ? 0.95 : 0.45, a: 1, tint: tok[2] === "-t" };
  let r, g, b, a = 1, m;
  if ((m = s.match(/^#([0-9a-f]{3})\b/))) [r, g, b] = [...m[1]].map((c) => parseInt(c + c, 16));
  else if ((m = s.match(/^#([0-9a-f]{6})/))) [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  else if ((m = s.match(/^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?/))) [r, g, b, a] = [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : parseFloat(m[4]) / (m[4].endsWith("%") ? 100 : 1)];
  else if (s === "white") [r, g, b] = [255, 255, 255];
  else if (s === "black") [r, g, b] = [0, 0, 0];
  else return { s: 0.5, l: 0.5, a: 1 };
  const R = r / 255, G = g / 255, B = b / 255, max = Math.max(R, G, B), min = Math.min(R, G, B), l = (max + min) / 2, d = max - min;
  return { s: d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1)), l, a };
}
const isTint = (c) => c && c.a > 0.15 && !(c.l > 0.97 && c.s < 0.5) && !(c.l > 0.99); // a visible box colour (not white)
const kindOfText = (c) => !c ? "body" : c.s > 0.35 && c.l > 0.2 && c.l < 0.85 ? "colour" : c.l > 0.5 ? (c.l > 0.9 ? "light" : "grey") : "body";
function px(v, parent) {
  const s = String(v || "").trim();
  let m;
  if ((m = s.match(/^([\d.]+)px$/))) return +m[1];
  if ((m = s.match(/^([\d.]+)(em|rem)$/))) return +m[1] * (m[2] === "em" ? parent : 16);
  if ((m = s.match(/^([\d.]+)%$/))) return (+m[1] / 100) * parent;
  if ((m = s.match(/^([\d.]+)pt$/))) return +m[1] * 1.333;
  return { small: 13, "x-small": 10, medium: 16, large: 18, "x-large": 24, larger: parent * 1.2, smaller: parent * 0.83 }[s] ?? null;
}

// ---------- pictures ----------
let reuse = null; // shared picture -> number of articles using it
function reuseCount(repo, src) {
  if (!src.includes("/shared/")) return 1;
  if (!reuse) {
    reuse = new Map();
    const dir = path.join(repo, "content/stories");
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".html")) continue;
      for (const k of new Set(fs.readFileSync(path.join(dir, f), "utf8").match(/shared\/[0-9a-f]+\.\w+/g) || [])) reuse.set(k, (reuse.get(k) || 0) + 1);
    }
  }
  return reuse.get(src.match(/shared\/[0-9a-f]+\.\w+/)?.[0]) || 1;
}
const cacheFile = process.env.IMG_CACHE;
const metaCache = cacheFile && fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {};
if (cacheFile) process.on("exit", () => fs.writeFileSync(cacheFile, JSON.stringify(metaCache)));
async function picture(repo, src) {
  const file = path.join(repo, "static", decodeURI(src.replace(/^\/+/, "").split("?")[0]));
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const key = `v2|${src}|${st.size}|${st.mtimeMs}`;
  if (metaCache[key]) return metaCache[key];
  try {
    const m = await sharp(file, { animated: true }).metadata();
    const { data } = await sharp(file, { pages: 1 }).resize(48, 48, { fit: "fill" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let clear = 0, white = 0;
    const cols = new Set();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) { clear++; continue; }
      if (data[i] > 238 && data[i + 1] > 238 && data[i + 2] > 238) white++;
      cols.add((data[i] >> 4) << 8 | (data[i + 1] >> 4) << 4 | (data[i + 2] >> 4));
    }
    // a small fingerprint, to tell the same picture saved twice
    const g = await sharp(file, { pages: 1 }).flatten({ background: "#fff" }).resize(8, 8, { fit: "fill" }).greyscale().raw().toBuffer();
    const avg = g.reduce((a, b) => a + b, 0) / g.length;
    const hash = [...g].map((v) => (v > avg ? 1 : 0)).join("");
    const n = data.length / 4;
    return (metaCache[key] = { w: m.width, h: m.pageHeight || m.height, pages: m.pages || 1, alpha: clear / n, white: white / n, colours: cols.size, hash });
  } catch { return null; }
}
function decorative(src, meta, share, uses, repo) {
  const name = src.split("/").pop();
  // a picture of ours whose file was never downloaded by the old import would show as an empty frame
  if (!meta && /^\/?media\//.test(src) && !fs.existsSync(path.join(repo, "static", decodeURI(src.replace(/^\/+/, "").split("?")[0])))) return true;
  if (rules.keepImages.some((k) => name.includes(k))) return false;
  if (rules.dropImages.some((k) => name.includes(k))) return true;
  // vector pictures are the editor's shapes (blobs, waves, frames); photos and posters are never SVG
  if (/\.svg$/i.test(name)) return true;
  if (!meta) return false;
  const { w, h } = meta;
  if (w < rules.imageMinWidth || h < rules.imageMinHeight) return true;
  if (Math.max(w / h, h / w) >= rules.thinRatio && Math.min(w, h) < 240) return true;
  if (share * WECHAT_WIDTH < 60) return true; // shown as a tiny icon
  if (meta.pages > 1 && (meta.colours <= 4 || meta.white >= 0.85)) return true; // an animated band or an animation that opens on a blank frame
  if (meta.white >= 0.98) return true; // an empty white picture (a spacer)
  if (meta.alpha >= rules.decorAlpha) {
    if (uses >= rules.decorReuse) return true;
    if (meta.colours <= rules.decorColours && share <= 0.5) return true;
    if (share * WECHAT_WIDTH <= 120) return true;
  }
  return false;
}

// ---------- reading the article into a list of blocks ----------
// Each block: { t: "text", html, text, size, kind, bold, italic, box, row, list }  or  { t: "img", src, share, box, row }
//             or { t: "table" | "quote" | "hr", html }
function read($, root) {
  const blocks = [];
  const boxes = new Map(); // id -> { parent, depth }
  let ids = 0;
  let buf = null; // inline content being collected: { parts: [], ctx }

  const flush = () => {
    if (!buf) return;
    const html = tidy(buf.parts.join(""));
    const text = clean(cheerio.load(`<i>${html}</i>`, null, false).text());
    if (text) {
      const allBold = buf.boldChars >= buf.chars * 0.9;
      blocks.push({ t: "text", html, text, size: buf.size, kind: buf.kind, bold: allBold, italic: buf.italicChars >= buf.chars * 0.9, align: buf.ctx.align, share: buf.ctx.share, box: buf.ctx.box, row: buf.ctx.row, list: buf.ctx.list, quote: buf.ctx.quote });
    }
    buf = null;
  };
  const add = (html, ctx, chars = 0) => {
    if (!buf) buf = { parts: [], ctx, chars: 0, boldChars: 0, italicChars: 0, sizes: {}, kinds: {} };
    buf.parts.push(html);
    if (chars) {
      buf.chars += chars;
      if (ctx.bold) buf.boldChars += chars;
      if (ctx.italic) buf.italicChars += chars;
      buf.sizes[ctx.size] = (buf.sizes[ctx.size] || 0) + chars;
      const k = kindOfText(ctx.colour);
      buf.kinds[k] = (buf.kinds[k] || 0) + chars;
      buf.size = +Object.entries(buf.sizes).sort((a, b) => b[1] - a[1])[0][0];
      buf.kind = Object.entries(buf.kinds).sort((a, b) => b[1] - a[1])[0][0];
    }
  };

  function visit(node, ctx) {
    if (node.type === "text") {
      const t = node.data.replace(/[​-‍﻿]/g, "");
      if (!t) return;
      const chars = t.replace(/[\s 　]/g, "").length;
      if (!chars && !buf) return;
      add($("<i>").text(t.replace(/[\r\n\t]+/g, " ")).html(), ctx, chars);
      return;
    }
    if (node.type !== "tag") return;
    const tag = node.name;
    if (["script", "style", "noscript", "iframe", "video", "audio", "mpvoice", "mpvideo", "svg", "button", "input", "select", "textarea", "template"].includes(tag)) return;
    const st = styleOf(node);
    if (st.display === "none" || st.visibility === "hidden") return;
    const c = { ...ctx };
    // pieces stacked in one grid cell: a collage, with stickers and frames laid over each other
    if (st["grid-row-start"] || st["grid-area"]) c.layer = true;
    if (st["font-size"]) c.size = px(st["font-size"], ctx.size) ?? ctx.size;
    if (st.color) c.colour = colour(st.color) || ctx.colour;
    const fw = st["font-weight"];
    if (fw) c.bold = /bold|bolder/.test(fw) || +fw >= 600;
    if (["strong", "b", "h1", "h2", "h3", "h4", "h5", "h6", "th"].includes(tag)) c.bold = true;
    if (["em", "i", "cite"].includes(tag) || st["font-style"] === "italic") c.italic = true;
    if (st["text-align"]) c.align = st["text-align"];
    if (/^h[1-6]$/.test(tag)) c.size = Math.max(c.size, 18);
    // how wide this part of the article was shown, as a share of the article
    const w = st.width || node.attribs?.width;
    if (w) {
      const v = String(w).trim();
      if (/%$/.test(v)) c.share = ctx.share * Math.min(1, parseFloat(v) / 100);
      else if (/^[\d.]+(px)?$/.test(v) && parseFloat(v) > 0) c.share = Math.min(ctx.share, parseFloat(v) / WECHAT_WIDTH);
    }
    if (st["max-width"] && /px$/.test(st["max-width"])) c.share = Math.min(c.share, parseFloat(st["max-width"]) / WECHAT_WIDTH);
    const isBlock = BLOCK.has(tag) || /^(block|flex|grid|inline-block|table|list-item)/.test(st.display || "");

    if (tag === "img") {
      const src = node.attribs.src || node.attribs["data-src"] || "";
      if (/^\/?media\//.test(src) || /^\/media\//.test(src)) {
        flush();
        blocks.push({ t: "img", src: src.startsWith("/") ? src : "/" + src, share: c.share, box: c.box, row: c.row, layer: c.layer, alt: node.attribs.alt || "" });
      }
      return;
    }
    if (tag === "table") {
      flush();
      blocks.push({ t: "table", html: tableHtml($, node), box: c.box, row: c.row });
      return;
    }
    if (tag === "hr") { flush(); return; }
    if (isBlock) {
      flush();
      // a tinted or framed box: remember it, so short passages in boxes can become note boxes
      const bg = colour(st["background-color"] || (st.background && !/url\(/.test(st.background) ? st.background.split(/\s+/)[0] : ""));
      const borders = ["border", "border-top", "border-bottom", "border-left", "border-right"].filter((k) => st[k] && /\d/.test(st[k]) && !/none|hidden|0px/.test(st[k].split(/\s+/)[1] || st[k])).length;
      if ((isTint(bg) || borders >= 2 || st["border-width"]) && c.share > 0.4) {
        const id = ++ids;
        boxes.set(id, { parent: ctx.box, bg: !!isTint(bg) });
        c.box = id;
      }
      // a row: children laid out side by side
      if (st.display === "flex" || (node.children || []).filter((k) => k.type === "tag" && /inline-block/.test(styleOf(k).display || "")).length > 1) c.row = ++ids;
      if (tag === "ul" || tag === "ol") c.list = { id: ++ids, ordered: tag === "ol" };
      if (tag === "blockquote") c.quote = ++ids;
      // background pictures that are the content of a box (a photo shown as a background)
      const bgUrl = (st["background-image"] || st.background || "").match(/url\(["']?(\/media\/[^"')]+)/);
      if (bgUrl && !clean($(node).text())) blocks.push({ t: "img", src: bgUrl[1], share: c.share, box: c.box, row: c.row, bgpic: true });
    }
    if (INLINE_KEEP[tag] === "br") { add("<br>", c); return; }
    const keep = !isBlock && INLINE_KEEP[tag];
    let open = "", close = "";
    if (keep === "a") {
      const href = node.attribs.href || "";
      if (/^(https?:|mailto:|tel:|#)/i.test(href)) { open = `<a href="${href.replace(/"/g, "&quot;")}">`; close = "</a>"; }
    } else if (keep === "strong" || keep === "em" || keep === "sup" || keep === "sub") { open = `<${keep}>`; close = `</${keep}>`; }
    else if (!isBlock && fw && c.bold && !ctx.bold) { open = "<strong>"; close = "</strong>"; }
    if (open) add(open, c);
    for (const k of node.children || []) visit(k, c);
    if (close) add(close, c);
    if (isBlock) flush();
  }

  // pictures drawn inside SVG (秀米's tap-to-show and sliding effects) become plain pictures; other SVG is decoration
  $(root).find("svg").each((_, el) => {
    const srcs = new Set();
    $(el).find("image").each((_, im) => { const h = im.attribs.href || im.attribs["xlink:href"]; if (h && /\/media\//.test(h)) srcs.add(h); });
    for (const m of String($(el).attr("style") || "").matchAll(/url\(["']?(\/media\/[^"')]+)/g)) srcs.add(m[1]);
    $(el).find("[style*=url]").each((_, k) => { for (const m of String($(k).attr("style")).matchAll(/url\(["']?(\/media\/[^"')]+)/g)) srcs.add(m[1]); });
    $(el).replaceWith([...srcs].map((s) => `<img src="${s}">`).join(""));
  });
  for (const k of $(root).contents().toArray()) visit(k, { size: 16, colour: null, bold: false, italic: false, align: "left", box: null, row: null, list: null, quote: null, share: 1 });
  flush();
  return { blocks, boxes };
}

function tableHtml($, table) {
  const rows = [];
  $(table).find("tr").each((_, tr) => {
    const cells = [];
    $(tr).children("td,th").each((_, td) => {
      const tag = td.name === "th" ? "th" : "td";
      const span = ["colspan", "rowspan"].filter((a) => td.attribs[a] && td.attribs[a] !== "1").map((a) => ` ${a}="${+td.attribs[a]}"`).join("");
      const inner = clean($(td).text()) ? inlineOnly($, td) : "";
      cells.push(`<${tag}${span}>${inner}</${tag}>`);
    });
    if (cells.length) rows.push(`<tr>${cells.join("")}</tr>`);
  });
  return `<div class="art-table"><table>${rows.join("")}</table></div>`;
}
const inlineOnlyHtml = (...a) => inlineOnly(...a);
function inlineOnly($, el) {
  const out = [];
  const walk = (n) => {
    if (n.type === "text") { out.push($("<i>").text(n.data).html()); return; }
    if (n.type !== "tag") return;
    const k = INLINE_KEEP[n.name];
    if (k === "br") { out.push("<br>"); return; }
    if (k === "a" && /^(https?:|mailto:)/.test(n.attribs.href || "")) { out.push(`<a href="${n.attribs.href.replace(/"/g, "&quot;")}">`); n.children.forEach(walk); out.push("</a>"); return; }
    if (k === "strong" || k === "em") { out.push(`<${k}>`); n.children.forEach(walk); out.push(`</${k}>`); return; }
    if (BLOCK.has(n.name) && out.length && out[out.length - 1] !== "<br>") out.push("<br>");
    (n.children || []).forEach(walk);
  };
  (el.children || []).forEach(walk);
  return out.join("").replace(/^(\s|<br>)+|(\s|<br>)+$/g, "");
}

// ---------- deciding what each block is ----------
function shape(blocks, boxes, { per, lead }) {
  // the body text's own size and colour: what most of the words are set in
  const sizeCount = {}, kindCount = {};
  let total = 0;
  for (const b of blocks) if (b.t === "text") {
    sizeCount[b.size] = (sizeCount[b.size] || 0) + W(b.text);
    kindCount[b.kind] = (kindCount[b.kind] || 0) + W(b.text);
    total += W(b.text);
  }
  const bodySize = +(Object.entries(sizeCount).sort((a, b) => b[1] - a[1])[0] || [16])[0];
  const lim = (n) => n * per;

  // boxes: a short passage in a box becomes a note box; a box holding most of the article is just the page
  const outer = (id) => { // the outermost box that is not most of the article
    let chain = [];
    for (let k = id; k; k = boxes.get(k).parent) chain.unshift(k);
    return chain.find((k) => boxText(k) / total < 0.5) || null;
  };
  const textIn = new Map();
  for (const b of blocks) if (b.t === "text") for (let k = b.box; k; k = boxes.get(k).parent) textIn.set(k, (textIn.get(k) || 0) + W(b.text));
  const boxText = (k) => textIn.get(k) || 0;
  for (const b of blocks) b.note = b.box ? outer(b.box) : null;
  const noted = blocks.filter((b) => b.t === "text" && b.note).reduce((s, b) => s + W(b.text), 0);
  const useNotes = total && noted / total <= rules.boxShareMax;
  const noteHasPic = new Set(blocks.filter((b) => b.t === "img" && b.note).map((b) => b.note));
  for (const b of blocks) if (!useNotes || noteHasPic.has(b.note) || boxText(b.note) < lim(40)) b.note = null;

  // pictures: drop decoration
  const items = blocks.filter((b) => b.t !== "img" || !b.drop);

  // text roles
  const isHeadingLike = (b) => b && b.t === "text" && !b.list && !b.quote && W(b.text) <= lim(rules.headingMaxLength) && !HEAD_END.test(b.text) && !/[。！？!?.…][”"’）)」』]$/.test(b.text) && !HINT.test(b.text) && (b.text.match(/\p{L}/gu) || []).length >= 2
    && !/^[QA问答][:：.、 ]/.test(b.text) && !LABEL.test(b.text) && (b.bold || b.size >= bodySize + 1.5 || b.kind === "colour" || (b.box && boxes.get(b.box)?.bg && boxText(b.box) <= W(b.text) + 2));
  for (let i = 0; i < items.length; i++) {
    const b = items[i];
    if (b.t !== "text") continue;
    if (BADGE.test(b.text) && W(b.text) <= 12) { b.role = "drop"; continue; }
    if (END.test(b.text)) { b.role = "drop"; continue; }
    // a line of nothing but symbols or emoji (a 🟦 marker on its own line, a row of dots)
    if (!/[\p{L}\p{N}]/u.test(b.text) && W(b.text) <= 6) { b.role = "drop"; continue; }
    if (HINT.test(b.text) && W(b.text) <= lim(24)) { b.role = "drop"; continue; }
    const prev = items.slice(0, i).reverse().find((x) => x.role !== "drop");
    // caption: right under a picture, short, and set apart (small, grey, italic) or starting like a caption
    if (prev && prev.t === "img" && !prev.drop && W(b.text) <= lim(rules.captionMaxLength) && !b.bold
      && (CAP_START.test(b.text) || b.size <= bodySize - 1 || b.kind === "grey" || b.kind === "light" || b.italic)) { b.role = "caption"; prev.caption = b; continue; }
    if (CAP_START.test(b.text) && W(b.text) <= lim(rules.captionMaxLength) && prev?.t === "img") { b.role = "caption"; prev.caption = b; continue; }
    // a narrow side column with a word or two, next to the text it decorates (a vertical "16 Days" label)
    if (b.row && b.share <= 0.3 && W(b.text) <= lim(12) && prev?.t !== "img" && items.some((x) => x.t === "text" && x.row === b.row && x.share >= 0.5)) { b.role = "drop"; continue; }
    if (isHeadingLike(b)) {
      // a run of bold short lines is a list or a poem, not headings
      const next = items.slice(i + 1).find((x) => x.role !== "drop" && !(x.t === "text" && BADGE.test(x.text) && W(x.text) <= 12));
      const prevH = prev && prev.t === "text" && prev.role !== "caption" && isHeadingLike(prev) && prev.bold === b.bold && prev.kind === b.kind;
      const nextH = next && isHeadingLike(next) && next.bold === b.bold && next.kind === b.kind;
      if (!prevH && !nextH && next) { b.role = "h2"; continue; }
      // two such lines together are a heading and its second line, unless a third follows
      if (!prevH && nextH && next) {
        const after = items.slice(items.indexOf(next) + 1).find((x) => x.role !== "drop");
        if (!(after && isHeadingLike(after) && after.bold === b.bold && after.kind === b.kind)) { b.role = "h2"; next.pair = true; continue; }
      }
      if (b.pair) { b.role = "h2"; continue; }
    }
    if (b.bold && b.kind === "colour" && !b.list && W(b.text) >= lim(rules.pullQuoteMin) && W(b.text) <= lim(rules.pullQuoteMax)) { b.role = "pull"; continue; }
    b.role = b.quote ? "quote" : "p";
  }
  const kept = items.filter((b) => b.role !== "drop" && !(b.t === "img" && b.drop));
  // headings: drop the dots and dashes around them, close up s p a c e d  letters
  for (const b of kept) if (b.role === "h2") {
    b.html = strip(b.html).replace(/^(?:[-—–·•●◆◇■□★☆|｜\s]|&nbsp;)+|(?:[-—–·•●◆◇■□★☆|｜\s]|&nbsp;)+$/g, "");
    if (/^(?:\p{Script=Han} )+\p{Script=Han}$/u.test(b.text)) b.html = b.html.replace(/ /g, "");
    b.text = clean(cheerio.load(`<i>${b.html}</i>`, null, false).text());
    if (!b.text) b.role = "drop";
  }
  // the same short line many times over is a field name in a list of entries ("Eligibility", "DAY 1"), not a heading
  const seen = {};
  for (const b of kept) if (b.role === "h2") seen[b.text] = (seen[b.text] || 0) + 1;
  for (const b of kept) if (b.role === "h2" && seen[b.text] >= 3) b.role = "label";
  // a heading straight after a heading is one level down ("特邀嘉宾" then the guest's name)
  const live = kept.filter((b) => b.role !== "drop");
  for (let i = 1; i < live.length; i++) if (live[i].role === "h2" && (live[i - 1].role === "h2" || live[i - 1].role === "h3")) live[i].role = "h3";
  // a few short bold lines that open with a quotation mark are one quotation, set out
  for (let i = 0; i < kept.length; i++) {
    const run = [];
    while (kept[i + run.length]?.t === "text" && kept[i + run.length].role === "p" && kept[i + run.length].bold && !kept[i + run.length].note && W(kept[i + run.length].text) <= lim(30)) run.push(kept[i + run.length]);
    if (run.length >= 2 && run.length <= 6 && /^[“"「『]/.test(run[0].text) && /[”"」』]$/.test(run[run.length - 1].text)) {
      run[0].role = "pull";
      run[0].html = run.map((r) => strip(r.html)).join("<br>");
      run.slice(1).forEach((r) => (r.role = "drop"));
      i += run.length - 1;
    }
  }
  // a long paragraph set all in bold or italics (the editors' way of marking a quotation) reads as plain text
  for (const b of kept) if (b.t === "text" && b.role === "p" && (b.bold || b.italic) && W(b.text) > lim(50)) b.html = strip(b.html);
  // the article's cover is shown above the text: don't show it again as the first picture
  if (lead) {
    const leadName = lead.src.split("/").pop();
    const first = items.slice(0, 8).find((b) => b.t === "img" && !b.drop);
    const same = (m) => m && lead.meta && m.hash && lead.meta.hash && [...m.hash].filter((c, k) => c !== lead.meta.hash[k]).length <= 6 && Math.abs(m.w / m.h - lead.meta.w / lead.meta.h) < 0.08;
    if (first && (first.src.split("/").pop() === leadName || same(first.meta)) && !items.slice(0, items.indexOf(first)).some((b) => b.t === "text" && b.role !== "drop")) first.drop = true;
  }
  return items.filter((b) => b.role !== "drop" && !(b.t === "img" && b.drop));
}

// ---------- writing it back ----------
function render(items, meta) {
  const out = [];
  const picHtml = (b) => {
    const m = meta.get(b.src);
    const size = m ? ` width="${m.w}" height="${m.h}"` : "";
    return `<img src="${b.src}" alt="${(b.alt || "").replace(/"/g, "&quot;")}"${size} loading="lazy">`;
  };
  const sizeClass = (b) => {
    const m = meta.get(b.src);
    const shown = Math.min(b.share, m ? m.w / WECHAT_WIDTH : 1);
    const tall = m && m.h > m.w * 1.15 ? " is-tall" : "";
    return (shown <= 0.4 ? " is-s" : shown <= 0.7 ? " is-m" : "") + tall;
  };
  const capHtml = (b) => b.caption ? `<figcaption>${b.caption.html.replace(CAP_STRIP, "")}</figcaption>` : "";
  let i = 0;
  while (i < items.length) {
    const b = items[i];
    if (b.t === "img") {
      // pictures next to each other in one row, with nothing between them, are one group
      const group = [b];
      while (items[i + group.length]?.t === "img" && b.row && items[i + group.length].row === b.row && !group[group.length - 1].caption) group.push(items[i + group.length]);
      if (group.length > 1) {
        const caps = group.filter((g) => g.caption).map((g) => g.caption.html.replace(CAP_STRIP, ""));
        out.push(`<figure class="art-fig art-fig--${Math.min(group.length, 3)}">${group.map(picHtml).join("")}${caps.length ? `<figcaption>${caps.join(" ")}</figcaption>` : ""}</figure>`);
      } else out.push(`<figure class="art-fig${sizeClass(b)}">${picHtml(b)}${capHtml(b)}</figure>`);
      i += group.length;
      continue;
    }
    if (b.t === "table") { out.push(b.html); i++; continue; }
    if (b.role === "caption") { i++; continue; } // written with its picture
    if (b.list) {
      const items2 = [];
      while (items[i]?.list?.id === b.list.id && items[i].t === "text") { items2.push(`<li>${items[i].html}</li>`); i++; }
      out.push(`<${b.list.ordered ? "ol" : "ul"}>${items2.join("")}</${b.list.ordered ? "ol" : "ul"}>`);
      continue;
    }
    if (b.note) {
      const inner = [];
      const id = b.note;
      while (items[i] && items[i].note === id && items[i].t === "text") {
        const x = items[i];
        if (x.role !== "drop") inner.push(x.role === "h2" || x.role === "h3" ? `<h3>${strip(x.html)}</h3>` : `<p>${x.html}</p>`);
        i++;
      }
      out.push(`<aside class="art-box">${inner.join("")}</aside>`);
      continue;
    }
    if (b.role === "drop") { i++; continue; }
    if (b.role === "label") { out.push(`<p class="art-label"><strong>${strip(b.html)}</strong></p>`); i++; continue; }
    if (b.role === "h2" || b.role === "h3") out.push(`<${b.role}>${strip(b.html)}</${b.role}>`);
    else if (b.role === "pull") out.push(`<blockquote class="art-pull"><p>${strip(b.html)}</p></blockquote>`);
    else if (b.role === "quote") {
      const qs = [];
      const id = b.quote;
      while (items[i] && items[i].quote === id && items[i].t === "text") { qs.push(`<p>${items[i].html}</p>`); i++; }
      out.push(`<blockquote>${qs.join("")}</blockquote>`);
      continue;
    } else out.push(`<p>${b.html}</p>`);
    i++;
  }
  return out.join("\n");
}
// WeChat indents with runs of no-break spaces and pads lines with <br>: one space, nothing at the ends
function tidy(html) {
  let h = html.replace(/(?:&nbsp;|\u00a0|\u3000|\s)+/g, " ").replace(/<(strong|em|sup|sub)>\s*<\/\1>/g, "").replace(/<\/(strong|em)>(\s*)<\1>/g, "$2");
  for (let k = 0; k < 3; k++) h = h.replace(/^(?:\s|<br>)+|(?:\s|<br>)+$/g, "").replace(/^<(strong|em)>(?:\s|<br>)+/, "<$1>").replace(/(?:\s|<br>)+<\/(strong|em)>$/, "</$1>");
  return h;
}
const strip = (html) => html.replace(/<\/?(strong|em|b|i)>/g, "");

// ---------- one article ----------
export async function plainStory(file, { dry = false, repo = defaultRepo } = {}) {
  const raw = fs.readFileSync(file, "utf8");
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) throw new Error(`${file}: no front matter`);
  let front = m[1];
  if (/^plain:\s*true/m.test(front)) return { file: path.basename(file), skipped: "already plain" };
  const $ = cheerio.load(raw.slice(m[0].length), null, false);
  // A reposted article: WeChat puts "以下文章来源于 X，作者 Y" and the editor's note (编者荐语) above the text, and a card
  // with the other account's avatar and blurb. Keep the source line and the note; the card is WeChat's.
  const source = clean($(".original_primary_card_tips").first().text()).replace(/\s+([，,])/g, "$1");
  const note = $(".original_primary_tips").first();
  const noteHtml = note.length && clean(note.text()) ? note.children("p").toArray().map((p) => `<p>${tidy(inlineOnlyHtml($, p))}</p>`).join("") : "";
  const root = $("#js_content").length ? $("#js_content")[0] : $.root()[0];
  const { blocks, boxes } = read($, root);
  const en = /stories-en/.test(file);
  const meta = new Map();
  const repeats = {};
  for (const b of blocks) if (b.t === "img") repeats[b.src] = (repeats[b.src] || 0) + 1;
  for (const b of blocks) if (b.t === "img") {
    if (!meta.has(b.src)) meta.set(b.src, await picture(repo, b.src));
    const m = meta.get(b.src);
    // a see-through sticker used again and again in the same article (flowers, brush strokes, a sun): a decoration.
    // A logo shown twice (an article with the Chinese and English text one after the other) has few colours and stays.
    // a see-through layer of a collage (a watercolour blob, a frame, a brush stroke): photos in it have no transparency
    if (m && b.layer && m.alpha >= 0.1) { b.drop = true; continue; }
    if (m && repeats[b.src] >= 2 && m.alpha >= rules.decorRepeatAlpha && (repeats[b.src] >= 3 || m.colours > rules.decorRepeatColours)) { b.drop = true; continue; }
    b.drop = decorative(b.src, meta.get(b.src), b.share, reuseCount(repo, b.src), repo) || (b.bgpic && !(meta.get(b.src)?.alpha < 0.05 && meta.get(b.src)?.colours > 40));
  }
  const leadSrc = (front.match(/^image:\s*"?([^"\n]+)"?/m) || [])[1];
  const lead = leadSrc && { src: leadSrc, meta: await picture(repo, leadSrc) };
  for (const b of blocks) if (b.t === "img") b.meta = meta.get(b.src);
  const items = shape(blocks, boxes, { per: en ? rules.englishFactor / 2 : 1, lead });
  if (process.env.PLAIN_DEBUG) for (const b of blocks) console.error(b.t, b.role || (b.drop ? "DROP" : ""), b.t === "img" ? b.src.split("/").pop().slice(0, 12) : JSON.stringify((b.text || b.t).slice(0, 24)), b.size, b.kind, b.bold ? "B" : "", "share", +(b.share || 0).toFixed(2), "row", b.row, "box", b.box);
  let body = render(items, meta);
  if (noteHtml) body = `<aside class="art-box">${noteHtml}</aside>\n${body}`;
  if (source) body = `<p class="art-source">${$("<i>").text(source).html()}</p>\n${body}`;
  const log = {
    file: path.relative(repo, file),
    pictures: items.filter((b) => b.t === "img").length,
    decorations: blocks.filter((b) => b.t === "img" && b.drop).length,
    headings: items.filter((b) => b.role === "h2" || b.role === "h3").map((b) => (b.role === "h3" ? "  " : "") + b.text),
    captions: items.filter((b) => b.role === "caption").length,
    pulls: items.filter((b) => b.role === "pull").length,
    notes: new Set(items.filter((b) => b.note).map((b) => b.note)).size,
  };
  front = /^plain:/m.test(front) ? front.replace(/^plain:.*$/m, "plain: true") : `${front}\nplain: true`;
  if (!dry) fs.writeFileSync(file, `---\n${front}\n---\n${body}\n`);
  return log;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const dry = process.argv.includes("--dry");
  const queue = [...files];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const f = queue.shift();
      try { console.log(JSON.stringify(await plainStory(path.resolve(f), { dry }))); }
      catch (e) { console.error(f, e.stack); process.exitCode = 1; }
    }
  }));
}
