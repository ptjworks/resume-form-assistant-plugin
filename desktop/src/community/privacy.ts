import type { Invoke } from "../api.ts";

const textPatterns = [
  /(?<!\d)(?:\+?86[\s-]*)?1[3-9](?:[\s-]*\d){9}(?!\d)/gu,
  /(?<!\d)\d{6}[\s-]*(?:18|19|20)\d{2}[\s-]*(?:0[1-9]|1[0-2])[\s-]*(?:0[1-9]|[12]\d|3[01])[\s-]*\d{3}[\dXx](?![\dXx])/gu,
  /(?<!\d)\d{6}(?:\d{2})(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}(?!\d)/gu,
  /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[A-Z0-9-]+\.)+[A-Z]{2,}/giu,
  /(?:https?:\/\/)?(?:[\w-]+\.)*(?:meeting\.tencent\.com|zoom\.us|meet\.google\.com|teams\.microsoft\.com|webex\.com|feishu\.cn|larksuite\.com|meet\.[\w.-]+|voovmeeting\.com)(?=\/)[^\s<>"，。；、]+|https?:\/\/[^\s<>"，。；、]*\/(?:meet|meeting|j|join)(?:[/?#][^\s<>"，。；、]*)?/giu,
];

function sensitiveRanges(text: string, compact = false) {
  let normalized = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let offset = 0;
  for (const char of text) {
    const end = offset + char.length;
    const part = char.normalize("NFKC");
    if (!(compact && /^\s+$/u.test(part))) {
      normalized += part;
      for (let index = 0; index < part.length; index++) {
        starts.push(offset);
        ends.push(end);
      }
    }
    offset = end;
  }
  return textPatterns.flatMap(pattern =>
    Array.from(normalized.matchAll(pattern), match => ({
      start: starts[match.index],
      end: ends[match.index + match[0].length - 1],
    }))).sort((a, b) => a.start - b.start);
}

export function maskCommunityText(text: string) {
  let cursor = 0;
  let result = "";
  for (const range of sensitiveRanges(text)) {
    if (range.start >= cursor) result += text.slice(cursor, range.start) + "［已遮盖］";
    cursor = Math.max(cursor, range.end);
  }
  return result + text.slice(cursor);
}

export interface ImageMask { x: number; y: number; width: number; height: number }
export interface ProcessedImage { image: string; thumbnail: string }
export interface LocalImage {
  id: string;
  name: string;
  mime: string;
  base64: string;
  manualMasks?: ImageMask[];
}
export interface PreviewImage {
  original: LocalImage;
  canvas: HTMLCanvasElement;
  masks: ImageMask[];
  processed: ProcessedImage;
}

type TextBox = { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } };

export function masksForLine(words: TextBox[]) {
  let text = "";
  const locations = words.map(word => {
    if (text) text += " ";
    const start = text.length;
    text += word.text;
    return { start, end: text.length, box: word.bbox };
  });
  const sensitive = [...sensitiveRanges(text), ...sensitiveRanges(text, true)];
  return locations.filter(location => sensitive.some(range => range.start < location.end && range.end > location.start))
    .map(({ box }) => ({
      x: box.x0 - 3, y: box.y0 - 3, width: box.x1 - box.x0 + 6, height: box.y1 - box.y0 + 6,
    }));
}

export async function renderCommunityImage(
  invoke: Invoke, source: HTMLCanvasElement, masks: ImageMask[],
): Promise<ProcessedImage> {
  const output = document.createElement("canvas");
  output.width = source.width;
  output.height = source.height;
  const context = output.getContext("2d");
  if (!context) throw new Error("无法处理图片。");
  context.drawImage(source, 0, 0);
  context.fillStyle = "#000";
  for (const { x, y, width, height } of masks) context.fillRect(x, y, width, height);
  return invoke("platform_prepare_community_image", { png: output.toDataURL("image/png").split(",")[1] });
}

export async function processCommunityImage(invoke: Invoke, original: LocalImage): Promise<PreviewImage> {
  const image = new Image();
  image.src = `data:${original.mime};base64,${original.base64}`;
  await image.decode();
  const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法处理图片。");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { recognizeImageLayout } = await import("../notes/ocr.ts");
  const lines = await recognizeImageLayout(canvas.toDataURL("image/png"));
  const masks = [...lines.flatMap(line => masksForLine(line.words)), ...(original.manualMasks ?? [])];
  return { original, masks, canvas, processed: await renderCommunityImage(invoke, canvas, masks) };
}
