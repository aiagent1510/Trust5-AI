import fs from "node:fs";
import { brotliDecompressSync } from "node:zlib";

const input = fs.readFileSync("/tmp/t5import/patch.br");
fs.writeFileSync("/tmp/t5import/patch", brotliDecompressSync(input));
console.log("Unpacked", input.length, "bytes");
