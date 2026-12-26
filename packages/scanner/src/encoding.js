// Text decoding for scanned files. Detect BOM, support UTF-8 and UTF-16 LE/BE,
// and fall back to UTF-8 with replacement characters. Never throws on bytes.

export function decodeBuffer(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { encoding: "utf8-bom", text: buf.subarray(3).toString("utf8") };
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { encoding: "utf16le", text: buf.subarray(2).toString("utf16le") };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const body = buf.subarray(2);
    const even = body.length - (body.length % 2);
    const swapped = Buffer.alloc(even);
    for (let i = 0; i < even; i += 2) {
      swapped[i] = body[i + 1];
      swapped[i + 1] = body[i];
    }
    return { encoding: "utf16be", text: swapped.toString("utf16le") };
  }
  return { encoding: "utf8", text: buf.toString("utf8") };
}
