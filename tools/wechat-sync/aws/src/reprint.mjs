// Signs that an article was taken from another account, so it must not go on the website before the editors confirm
// they have permission. Used by the Chrome extension route (index.mjs) and the batch import (import-drafts.mjs).
// The bookmark reads WeChat's "以下文章来源于" card (#js_share_source); the text phrases catch manual reprints.
// 编译 and 翻译 are AWDPI's own columns, and image credits ("图片来源") are not reprints.
import { plainText } from "./classify.mjs";

export const REPRINT = /转载自|转自[^\s，。]{1,20}(公众号|微信)|经授权转载|授权转载|本文来源于|文章来源[:：]/;

// The sign found (a short text to show), or "".
export function reprintSign(article) {
  const share = String(article.shareSource || "");
  if (/来源于|转载/.test(share)) return share.slice(0, 80);
  return (plainText(article.html || "").match(REPRINT) || [])[0] || "";
}
