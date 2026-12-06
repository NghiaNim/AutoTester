/**
 * Handwritten page images for the filled-in submissions: what each attempt's pen marks look like on paper, as a clean
 * scan and as a phone photo. `fixtures/build-submissions.ts` writes them under fixtures/submissions/build/ (git-ignored).
 *
 * Every image is byte-stable: randomness comes only from a seed string (attempt, version and upload), nothing reads
 * the clock, and the encoders write no metadata. Building twice on the same machine gives identical bytes, so model
 * calls on these images are served from the call cache on reruns.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { examHtml, pagesFromManifest } from "@/lib/render/exam-html";
import type { Layout, Marks } from "@/lib/render/exam-html";
import { qrSvg } from "@/lib/render/qr";
import type { RenderedExam } from "@/lib/schemas";
import type { HandwritingFont, SubmissionResponse } from "../../../evals/lib/submissions";

/** The scan version: a flatbed scan at 150 dpi. */
export const SCAN_DPI = 150;
/** Photos start from a 200 dpi render, the detail a phone camera gets of a page that fills most of the frame. */
export const PHOTO_DPI = 200;
/** A phone photo's frame (3:4), portrait; a photo turned 90° is landscape. */
const PHOTO_FRAME = { width: 2250, height: 3000 };

/** Where macOS keeps its fonts. */
export const FONT_DIRS = ["/System/Library/Fonts", "/System/Library/Fonts/Supplemental"];
/** The file each handwriting font is installed as. */
export const FONT_FILES: Record<HandwritingFont, string> = {
  "Bradley Hand": "Bradley Hand Bold.ttf",
  Noteworthy: "Noteworthy.ttc",
  "Chalkboard SE": "ChalkboardSE.ttc",
  "Marker Felt": "MarkerFelt.ttc",
  "Snell Roundhand": "SnellRoundhand.ttc",
};

/** Handwriting fonts with no file in any of `dirs`; Chrome would silently write their answers in another font. */
export function missingFonts(dirs: string[] = FONT_DIRS): HandwritingFont[] {
  return (Object.keys(FONT_FILES) as HandwritingFont[]).filter((font) => !dirs.some((dir) => existsSync(path.join(dir, FONT_FILES[font]))));
}

/** Photo rotation by attempt: these attempts' photos were taken with the phone turned (no orientation tag). */
export const PHOTO_TURNS: Record<string, 90 | 180> = {
  "cells-final-1": 90,
  "renaissance-quiz-2": 180,
};

/** The pen marks of an attempt's responses: circled options (a changed answer's first choice struck through), written answers, part by part. */
export function marksFor(responses: SubmissionResponse[]): Marks {
  const marks: Marks = {};
  for (const r of responses) {
    if (r.kind === "blank") continue;
    const mark = (marks[r.number] ??= {});
    if (r.kind === "option") {
      mark.option = r.option;
      if (r.changed_from !== undefined) mark.crossed = r.changed_from;
    } else if (r.part !== undefined) mark.parts = { ...mark.parts, [r.part]: r.text! };
    else mark.text = r.text;
  }
  return marks;
}

/** The exam's printed pages, with its QR codes, carrying `marks` in `font`. */
export async function filledExamHtml(exam: RenderedExam, layout: Layout, marks: Marks, font: string | undefined): Promise<string> {
  const manifest = exam.layout_manifest;
  const qr = await Promise.all(manifest.pages.map((p) => qrSvg(p.qr_payload)));
  return examHtml(exam, layout, { pages: pagesFromManifest(exam, manifest), qr, marks, ...(font ? { handwritingFont: font } : {}) });
}

/* ---------- seeded randomness ---------- */

/** A random number generator in [0, 1) seeded from a string (sha256, then mulberry32). */
export function seeded(seed: string): () => number {
  let state = createHash("sha256").update(seed).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const between = (random: () => number, low: number, high: number) => low + (high - low) * random();
const round = (value: number, digits: number) => Number(value.toFixed(digits));

async function rawRgb(png: Uint8Array): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(png).flatten({ background: "#ffffff" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/* ---------- the scan ---------- */

/**
 * A clean flatbed scan: the page at its own size on slightly gray paper, with light sensor grain (the same on every
 * channel) and a few dust specks. PNG.
 */
export async function scanImage(page: Uint8Array, seed: string): Promise<Uint8Array> {
  const random = seeded(seed);
  const { data, width, height } = await rawRgb(page);
  const paper = between(random, 0.965, 0.985);
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < width * height; i++) {
    // About 1.4 levels of grain (a sum of three uniforms), and one pixel in 400 a speck of dust.
    let noise = (random() + random() + random() - 1.5) * 2.8;
    if (random() < 0.0025) noise -= 30 + 70 * random();
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.max(0, Math.min(255, Math.round(data[i * 3 + c]! * paper + noise)));
  }
  return new Uint8Array(await sharp(out, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 9 }).toBuffer());
}

/* ---------- the photo ---------- */

export type PhotoSettings = {
  /** The phone held upright (0), sideways (90) or upside down (180), with no orientation tag. */
  turn: 0 | 90 | 180;
  /** Degrees of hand tilt on top of the turn, 2 to 8 either way. */
  tilt: number;
  /** How much of the frame the page fills. */
  fill: number;
  /** Where the page's center sits, as a share of the frame from its center. */
  offset: [number, number];
  /** Perspective: the far edge of the page is shorter by this share of the page's width on each side. */
  keystone: number;
  /** Which edge of the page is farther from the camera. */
  far: "top" | "bottom";
  /** A shadow across the photo: the darkest side keeps this share of its light, and the gradient's direction in degrees. */
  shadow: number;
  shadowAngle: number;
  /** Gaussian blur, in pixels of the photo. */
  blur: number;
  /** JPEG quality. */
  quality: number;
  /** The table under the page. */
  table: [number, number, number];
};

/** A phone photo's settings, drawn from `seed`. */
export function photoSettings(seed: string, turn: 0 | 90 | 180): PhotoSettings {
  const random = seeded(seed);
  const sign = random() < 0.5 ? -1 : 1;
  const shade = Math.round(between(random, 45, 95));
  return {
    turn,
    tilt: round(sign * between(random, 2, 8), 2),
    fill: round(between(random, 0.84, 0.92), 3),
    offset: [round(between(random, -0.015, 0.015), 4), round(between(random, -0.015, 0.015), 4)],
    keystone: round(between(random, 0.015, 0.045), 4),
    far: random() < 0.5 ? "top" : "bottom",
    shadow: round(between(random, 0.6, 0.8), 3),
    shadowAngle: Math.round(between(random, 0, 360)),
    blur: round(between(random, 0.5, 1.2), 2),
    quality: Math.round(between(random, 60, 75)),
    table: [shade, Math.round(shade * 0.88), Math.round(shade * 0.76)],
  };
}

/** Solves the 8×8 system for the homography that maps each `from[i]` to `to[i]`. */
function homography(from: [number, number][], to: [number, number][]): number[] {
  const rows: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i]!;
    const [u, v] = to[i]!;
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let pivot = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(rows[r]![c]!) > Math.abs(rows[pivot]![c]!)) pivot = r;
    [rows[c], rows[pivot]] = [rows[pivot]!, rows[c]!];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const factor = rows[r]![c]! / rows[c]![c]!;
      for (let k = c; k < 9; k++) rows[r]![k]! -= factor * rows[c]![k]!;
    }
  }
  return [...rows.map((row, i) => row[8]! / row[i]!), 1];
}

/**
 * A phone photo of the page: turned and tilted, seen in perspective on a table, under a shadow gradient, slightly
 * blurred and saved as a JPEG.
 */
export async function photoImage(page: Uint8Array, settings: PhotoSettings): Promise<Uint8Array> {
  const { data, width: pw, height: ph } = await rawRgb(page);
  const sideways = settings.turn === 90;
  const W = sideways ? PHOTO_FRAME.height : PHOTO_FRAME.width;
  const H = sideways ? PHOTO_FRAME.width : PHOTO_FRAME.height;

  // The page's corners (top-left, top-right, bottom-right, bottom-left), turned and tilted about its center.
  const theta = ((settings.turn + settings.tilt) * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const corners: [number, number][] = [[0, 0], [pw, 0], [pw, ph], [0, ph]];
  const turned = corners.map(([x, y]): [number, number] => [(x - pw / 2) * cos - (y - ph / 2) * sin, (x - pw / 2) * sin + (y - ph / 2) * cos]);
  const spanX = Math.max(...turned.map((p) => p[0])) - Math.min(...turned.map((p) => p[0]));
  const spanY = Math.max(...turned.map((p) => p[1])) - Math.min(...turned.map((p) => p[1]));
  const scale = settings.fill * Math.min(W / spanX, H / spanY);
  const cx = W / 2 + settings.offset[0] * W;
  const cy = H / 2 + settings.offset[1] * H;
  const placed = turned.map(([x, y]): [number, number] => [cx + scale * x, cy + scale * y]);

  // Perspective: the far edge's two corners move toward each other along that edge.
  const pull = settings.keystone * pw * scale;
  const [a, b] = settings.far === "top" ? [0, 1] : [3, 2];
  placed[a] = [placed[a]![0] + pull * cos, placed[a]![1] + pull * sin];
  placed[b] = [placed[b]![0] - pull * cos, placed[b]![1] - pull * sin];

  // For each photo pixel, the page point it shows (bilinear), or the table; then the shadow.
  const toPage = homography(placed, corners);
  const shadowX = Math.cos((settings.shadowAngle * Math.PI) / 180);
  const shadowY = Math.sin((settings.shadowAngle * Math.PI) / 180);
  const reach = Math.abs(shadowX) * W + Math.abs(shadowY) * H;
  const out = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const X = x + 0.5;
      const Y = y + 0.5;
      const w = toPage[6]! * X + toPage[7]! * Y + 1;
      const u = (toPage[0]! * X + toPage[1]! * Y + toPage[2]!) / w - 0.5;
      const v = (toPage[3]! * X + toPage[4]! * Y + toPage[5]!) / w - 0.5;
      const along = ((X - W / 2) * shadowX + (Y - H / 2) * shadowY) / reach + 0.5;
      const light = settings.shadow + (1 - settings.shadow) * Math.min(1, Math.max(0, along));
      const o = (y * W + x) * 3;
      if (u < 0 || v < 0 || u > pw - 1 || v > ph - 1) {
        for (let c = 0; c < 3; c++) out[o + c] = Math.round(settings.table[c]! * light);
        continue;
      }
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const x1 = Math.min(pw - 1, x0 + 1);
      const y1 = Math.min(ph - 1, y0 + 1);
      const fx = u - x0;
      const fy = v - y0;
      for (let c = 0; c < 3; c++) {
        const top = data[(y0 * pw + x0) * 3 + c]! * (1 - fx) + data[(y0 * pw + x1) * 3 + c]! * fx;
        const bottom = data[(y1 * pw + x0) * 3 + c]! * (1 - fx) + data[(y1 * pw + x1) * 3 + c]! * fx;
        out[o + c] = Math.round((top * (1 - fy) + bottom * fy) * light);
      }
    }
  }
  const jpeg = await sharp(out, { raw: { width: W, height: H, channels: 3 } }).blur(settings.blur).jpeg({ quality: settings.quality }).toBuffer();
  return new Uint8Array(jpeg);
}
