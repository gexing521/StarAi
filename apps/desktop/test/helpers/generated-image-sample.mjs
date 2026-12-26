import { crc32, deflateSync } from "node:zlib";

// A lossless RGB image with real UHD scanlines. Storing the pixels without
// compression crosses both the old 16 MiB result and 20 MiB preview limits.
export function uhdPng() {
  const chunk = (name, data) => {
    const output = Buffer.alloc(12 + data.length);
    output.writeUInt32BE(data.length);
    output.write(name, 4);
    data.copy(output, 8);
    output.writeUInt32BE(crc32(output.subarray(4, -4)), output.length - 4);
    return output;
  };
  const width = 3840;
  const height = 2160;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = 1 + width * 3;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const row = pixels.subarray(y * stride + 1, (y + 1) * stride);
    row.fill(Buffer.from([22 + y / 12, 83 + y / 18, 170 + y / 35]));
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels, { level: 0 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}
