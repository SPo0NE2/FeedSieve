import { mkdir, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import path from "node:path";

const directory = fileURLToPath(new URL("../extension/icons/", import.meta.url));
await mkdir(directory, { recursive: true });

function crc32(buffer) {
  let checksum = 0xffffffff;
  for (const byte of buffer) {
    checksum ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0);
    }
  }
  return (checksum ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([size, name, data, checksum]);
}

function inside(xPosition, yPosition) {
  const radius = 12;
  const nearestX = Math.max(radius, Math.min(40 - radius, xPosition));
  const nearestY = Math.max(radius, Math.min(40 - radius, yPosition));
  return (xPosition - nearestX) ** 2 + (yPosition - nearestY) ** 2 <= radius ** 2;
}

function bar(xPosition, yPosition) {
  for (const [start, end, height] of [[11, 29, 12], [14, 26, 19], [17, 23, 26]]) {
    const nearestX = Math.max(start, Math.min(end, xPosition));
    if ((xPosition - nearestX) ** 2 + (yPosition - height) ** 2 <= 1.5 ** 2) return true;
  }
  return false;
}

for (const size of [16, 32, 48, 128]) {
  const pixels = Buffer.alloc((size * 4 + 1) * size);
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      let coverage = 0;
      let white = 0;
      for (let sampleY = 0; sampleY < 4; sampleY += 1) {
        for (let sampleX = 0; sampleX < 4; sampleX += 1) {
          const xPosition = ((column + (sampleX + 0.5) / 4) / size) * 40;
          const yPosition = ((row + (sampleY + 0.5) / 4) / size) * 40;
          if (inside(xPosition, yPosition)) coverage += 1;
          if (bar(xPosition, yPosition)) white += 1;
        }
      }
      const offset = row * (size * 4 + 1) + 1 + column * 4;
      pixels[offset] = Math.round(15 + (240 * white) / 16);
      pixels[offset + 1] = Math.round(118 + (137 * white) / 16);
      pixels[offset + 2] = Math.round(110 + (145 * white) / 16);
      pixels[offset + 3] = Math.round((255 * coverage) / 16);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const image = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))
  ]);
  await writeFile(path.join(directory, `icon${size}.png`), image);
}
console.log("Generated extension icons (16 / 32 / 48 / 128).");
