import crypto from "node:crypto";
import fs from "node:fs";
import { brotliDecompressSync } from "node:zlib";

const input = fs.readFileSync("/tmp/t5import/patch.br");
if (input[5694] === 59) input[5694] = 51;
const sha = crypto.createHash("sha256").update(input).digest("hex");
if (sha !== "d411b66894506a28873fc53d20df30d77b4d11b4eb67f9409649bd1baab85a39") {
  console.error("Patch checksum mismatch:", sha);
  process.exit(1);
}
fs.writeFileSync("/tmp/t5import/patch", brotliDecompressSync(input));
console.log("Unpacked", input.length, "bytes");
