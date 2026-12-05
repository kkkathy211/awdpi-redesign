// Finds a QR code in an image file. Used by clean.mjs to tell QR codes apart from ordinary pictures.
// WeChat QR codes often carry a logo in the middle and sit on a coloured card, so each image is tried at a few
// sizes, plain and with its contrast stretched to black and white.
import sharp from "sharp";
import jsQR from "jsqr";
import fs from "node:fs";

// Results are kept for the run; with QR_CACHE=<file> they are also kept on disk between runs (keyed by file, size and
// modification time), which makes re-running clean.mjs over every article quick.
const cache = new Map();
const diskFile = process.env.QR_CACHE;
const disk = diskFile && fs.existsSync(diskFile) ? JSON.parse(fs.readFileSync(diskFile, "utf8")) : {};
if (diskFile) process.on("exit", () => fs.writeFileSync(diskFile, JSON.stringify(disk)));
const stamp = (file) => { try { const st = fs.statSync(file); return `${file}|${st.size}|${st.mtimeMs}`; } catch { return file; } };

// jsQR wants 4 channels; sharp gives 1 after greyscale.
function rgba(data, { width, height, channels }) {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    const v = data[j];
    out[i * 4] = v; out[i * 4 + 1] = channels >= 3 ? data[j + 1] : v; out[i * 4 + 2] = channels >= 3 ? data[j + 2] : v; out[i * 4 + 3] = 255;
  }
  return out;
}

export async function readQr(file) {
  if (cache.has(file)) return cache.get(file);
  const key = diskFile ? stamp(file) : null;
  if (key && key in disk) { cache.set(file, disk[key]); return disk[key]; }
  let found = null;
  try {
    const meta = await sharp(file, { animated: false }).metadata();
    if (meta.width >= 60 && meta.height >= 60) {
      for (const width of [600, 360, 1000]) {
        for (const threshold of [0, 140]) {
          let img = sharp(file, { animated: false }).flatten({ background: "#ffffff" }).resize({ width: Math.min(width, meta.width * 2) }).greyscale().normalise();
          if (threshold) img = img.threshold(threshold);
          const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
          const r = jsQR(rgba(data, info), info.width, info.height, { inversionAttempts: "attemptBoth" });
          if (r && r.data.trim()) {
            const box = r.location;
            const side = Math.max(box.topRightCorner.x - box.topLeftCorner.x, box.bottomLeftCorner.y - box.topLeftCorner.y);
            found = { data: r.data.trim(), share: side / info.width }; // share: how much of the picture's width the code takes
            break;
          }
        }
        if (found) break;
      }
    }
  } catch (e) { if (process.env.QR_DEBUG) console.error(file, e.message); }
  cache.set(file, found);
  if (key) disk[key] = found;
  return found;
}

// What a QR code leads to. "wechat" codes (an official account, a person, a group) only make sense inside WeChat
// and are taken out of web articles; others (sign-up forms, Zoom, tickets) are content and stay.
export function qrKind(data) {
  if (/^(https?:\/\/)?(weixin\.qq\.com\/(r|g|f|q)\/|u\.wechat\.com\/|wxaurl\.cn|mp\.weixin\.qq\.com\/(mp\/(profile|qrcode)|a\/))/i.test(data)) return "wechat";
  return "link";
}
