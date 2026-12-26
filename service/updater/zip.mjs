// Minimal safe ZIP reader for the Trust5 updater. Zero npm dependencies.
// Reads the central directory, supports stored (0) and deflated (8) entries,
// checks CRC-32 and sizes, and refuses path traversal, absolute paths, symlink
// entries (by file mode), encryption, zip64 and oversized archives.

import { inflateRawSync } from "node:zlib";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, sep } from "node:path";
import { UpdateError } from "./core.mjs";

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function findEndOfCentralDirectory(buf) {
  const min = Math.max(0, buf.length - 0xffff - 22);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

function safeEntryPath(name) {
  const slashed = String(name || "").replace(/\\/g, "/");
  if (!slashed || slashed.startsWith("/") || /^[A-Za-z]:/.test(slashed)) {
    throw new UpdateError("bad_zip", `Unsafe path in update package: ${name}`);
  }
  if (slashed.includes("\0")) throw new UpdateError("bad_zip", "Update package has an invalid file name.");
  const parts = slashed.split("/");
  if (parts.some((p) => p === ".." || p === ".")) {
    throw new UpdateError("bad_zip", `Unsafe path in update package: ${name}`);
  }
  return parts.filter(Boolean).join(sep);
}

// Returns [{ name, data }] without touching the disk.
export function readZipEntries(buffer, { maxEntries = 2000, maxBytes = 250 * 1024 * 1024 } = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 22) throw new UpdateError("bad_zip", "The update file is not a ZIP package.");
  const eocd = findEndOfCentralDirectory(buf);
  if (eocd < 0) throw new UpdateError("bad_zip", "The update file is not a ZIP package.");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new UpdateError("bad_zip", "ZIP64 update packages are not supported.");
  }
  if (count > maxEntries) throw new UpdateError("bad_zip", `Update package has too many files (${count}).`);
  if (cdOffset < 0 || cdOffset + cdSize > buf.length) throw new UpdateError("bad_zip", "The update ZIP directory is damaged.");

  const entries = [];
  let total = 0;
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== CENTRAL_SIG) {
      throw new UpdateError("bad_zip", "The update ZIP directory is damaged.");
    }
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const madeBy = buf.readUInt16LE(pos + 4);
    const externalAttr = buf.readUInt32LE(pos + 38);
    const localOffset = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw new UpdateError("bad_zip", "The update ZIP directory is damaged.");
    }
    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;
    if (flags & 0x1) throw new UpdateError("bad_zip", "Encrypted ZIP entries are not supported.");
    // Unix symlink: made-by Unix (3) and mode bits S_IFLNK.
    const unixMode = madeBy >> 8 === 3 ? externalAttr >>> 16 : 0;
    if ((unixMode & 0o170000) === 0o120000) {
      throw new UpdateError("bad_zip", `Symbolic links are not allowed in update packages: ${rawName}`);
    }
    if (rawName.endsWith("/")) continue; // directory entry, created on demand
    const name = safeEntryPath(rawName);
    if (method !== 0 && method !== 8) throw new UpdateError("bad_zip", `Unsupported ZIP compression method ${method}.`);
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new UpdateError("bad_zip", "ZIP64 update packages are not supported.");
    }
    total += uncompSize;
    if (total > maxBytes) throw new UpdateError("bad_zip", "The update package expands to more data than Trust5 allows.");
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOCAL_SIG) {
      throw new UpdateError("bad_zip", `Local ZIP header is damaged for ${rawName}.`);
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > buf.length) throw new UpdateError("bad_zip", `ZIP data is cut short for ${rawName}.`);
    const compressed = buf.subarray(dataStart, dataStart + compSize);
    let data;
    try {
      data = method === 8 ? inflateRawSync(compressed) : Buffer.from(compressed);
    } catch {
      throw new UpdateError("bad_zip", `Could not open ${rawName} in the update package.`);
    }
    if (data.length !== uncompSize) throw new UpdateError("bad_zip", `Size check failed for ${rawName}.`);
    if (crc32(data) !== crc) throw new UpdateError("bad_zip", `Checksum failed for ${rawName}.`);
    entries.push({ name, data });
    if (entries.length > maxEntries) throw new UpdateError("bad_zip", "Update package has too many files.");
  }
  if (!entries.length) throw new UpdateError("bad_zip", "The update package is empty.");
  return entries;
}

export function extractZipBuffer(buffer, destDir, opts = {}) {
  const entries = readZipEntries(buffer, opts);
  mkdirSync(destDir, { recursive: true });
  for (const { name, data } of entries) {
    const out = join(destDir, name);
    // Second guard against traversal after platform normalization.
    const rel = normalize(out).slice(normalize(destDir).length);
    if (rel.startsWith("..") || rel.includes(`..${sep}`)) throw new UpdateError("bad_zip", `Unsafe path in update package: ${name}`);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, data);
  }
  return entries.map((e) => e.name);
}

export function extractZipFile(zipPath, destDir, opts = {}) {
  return extractZipBuffer(readFileSync(zipPath), destDir, opts);
}
