import { createRiffContainer, decode, decodeAnimation, getWebpInfo, parseRiff } from "@stacksjs/ts-webp";
import { GifReader } from "omggif";
import { PNG } from "pngjs";
import { MAX_CHUNKS_PER_DOC } from "./limits.ts";

const MAX_DECODED_BYTES = 250 * 1024 * 1024;

function canvas(width: number, height: number, frames: number) {
  if (!width || !height || !frames || frames > MAX_CHUNKS_PER_DOC || width * height * 4 > MAX_DECODED_BYTES) {
    throw new Error("The image exceeds the decoder's working memory or figure allowance.");
  }
  return new PNG({ width, height, fill: true });
}

function clearRect(image: PNG, x: number, y: number, width: number, height: number, color: number) {
  const rgba = Buffer.alloc(4);
  rgba.writeUInt32BE(color >>> 0);
  for (let row = y; row < y + height; row++) {
    const start = (row * image.width + x) * 4;
    image.data.fill(rgba, start, start + width * 4);
  }
}

function* gifFrames(bytes: Buffer) {
  const reader = new GifReader(bytes);
  const image = canvas(reader.width, reader.height, reader.numFrames());
  const paletteOffset = 13 + bytes[11] * 3;
  const background = bytes[10] & 128 ? ((bytes.readUIntBE(paletteOffset, 3) << 8) | 255) >>> 0 : 0;
  if (reader.frameInfo(0).transparent_index == null) clearRect(image, 0, 0, image.width, image.height, background);
  for (let i = 0; i < reader.numFrames(); i++) {
    const frame = reader.frameInfo(i);
    if (frame.x + frame.width > image.width || frame.y + frame.height > image.height) throw new Error("Invalid GIF frame dimensions.");
    const previous = frame.disposal === 3 ? Buffer.from(image.data) : undefined;
    reader.decodeAndBlitFrameRGBA(i, image.data);
    yield PNG.sync.write(image);
    if (previous) image.data = previous;
    if (frame.disposal === 2) clearRect(image, frame.x, frame.y, frame.width, frame.height, frame.transparent_index == null ? background : 0);
  }
}

function* webpFrames(bytes: Buffer) {
  const chunks: { fourCC: string; data: Uint8Array }[] = parseRiff(bytes);
  const info = getWebpInfo(chunks);
  const parts = chunks.filter(chunk => chunk.fourCC === "ANMF");
  const image = canvas(info.width, info.height, parts.length || 1);
  if (!info.hasAnimation) {
    image.data = Buffer.from(decode(bytes).data);
    yield PNG.sync.write(image);
    return;
  }
  const header = chunks.filter(chunk => chunk.fourCC === "VP8X" || chunk.fourCC === "ANIM");
  for (const [index, part] of parts.entries()) {
    const dataView = Buffer.from(part.data.buffer, part.data.byteOffset, part.data.byteLength);
    if (dataView.readUIntLE(6, 3) >= image.width || dataView.readUIntLE(9, 3) >= image.height) throw new Error("Invalid WebP frame dimensions.");
    const animation = decodeAnimation(createRiffContainer([...header, part]));
    const frame = animation.frames[0];
    const bg = animation.backgroundColor;
    const background = ((bg << 8) | (bg >>> 24)) >>> 0;
    if (!index) clearRect(image, 0, 0, image.width, image.height, background);
    const { width, height, data } = frame.image;
    if (frame.x + width > image.width || frame.y + height > image.height) throw new Error("Invalid WebP frame dimensions.");
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const src = (y * width + x) * 4;
        const dst = ((y + frame.y) * image.width + x + frame.x) * 4;
        const alpha = data[src + 3] / 255;
        const under = frame.blend === "replace" ? 0 : image.data[dst + 3] / 255 * (1 - alpha);
        const total = alpha + under;
        for (let c = 0; c < 3; c++) image.data[dst + c] = total ? Math.round((data[src + c] * alpha + image.data[dst + c] * under) / total) : 0;
        image.data[dst + 3] = Math.round(total * 255);
      }
    }
    yield PNG.sync.write(image);
    if (frame.dispose === "background") clearRect(image, frame.x, frame.y, width, height, background);
  }
}

export function rasterFrames(bytes: Buffer, type: "image/gif" | "image/webp") {
  return type === "image/gif" ? gifFrames(bytes) : webpFrames(bytes);
}
