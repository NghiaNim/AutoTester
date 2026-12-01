import jsQR from "jsqr";
import QRCode from "qrcode";
import sharp from "sharp";

const PREFIX = "MTS1";

/** What every printed page's QR code says: the exam and the page, e.g. `MTS1:ex-abc123:2/3`. */
export function qrPayload(examId: string, page: number, pageCount: number): string {
  return `${PREFIX}:${examId}:${page}/${pageCount}`;
}

export function parseQrPayload(text: string): { exam_id: string; page: number; page_count: number } | null {
  const match = /^MTS1:(.+):(\d+)\/(\d+)$/.exec(text.trim());
  if (!match) return null;
  const page = Number(match[2]);
  const page_count = Number(match[3]);
  if (page < 1 || page > page_count) return null;
  return { exam_id: match[1]!, page, page_count };
}

export async function qrSvg(payload: string): Promise<string> {
  return QRCode.toString(payload, { type: "svg", errorCorrectionLevel: "M", margin: 2, color: { dark: "#000000", light: "#ffffff" } });
}

/** Reads a QR code from a picture: at full size first, then at half size (jsQR misses very large codes). */
export async function decodeQr(image: Uint8Array): Promise<string | null> {
  const { width } = await sharp(image).metadata();
  if (!width) return null;
  for (const scale of [1, 0.5]) {
    const pipeline = sharp(image).rotate().flatten({ background: "#ffffff" });
    if (scale !== 1) pipeline.resize(Math.max(1, Math.round(width * scale)));
    const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const code = jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), info.width, info.height);
    if (code?.data) return code.data;
  }
  return null;
}
