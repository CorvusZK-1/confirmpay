// Fails if deployed bytecode contains Cancun-only opcodes (Aevum runs Shanghai).
import fs from "node:fs";
const BAD = { 0x5c: "TLOAD", 0x5d: "TSTORE", 0x5e: "MCOPY", 0x49: "BLOBHASH", 0x4a: "BLOBBASEFEE" };
let fail = false;
for (const c of ["PayeeRegistry", "ConfirmPay", "IdentityRegistry8004"]) {
  const j = JSON.parse(fs.readFileSync(`out/${c}.sol/${c}.json`, "utf8"));
  const hex = j.deployedBytecode.object.replace(/^0x/, "");
  const b = Buffer.from(hex, "hex");
  // stop at CBOR metadata
  const metaLen = b.readUInt16BE(b.length - 2) + 2;
  for (let i = 0; i < b.length - metaLen; i++) {
    const op = b[i];
    if (op >= 0x60 && op <= 0x7f) { i += op - 0x5f; continue; }
    if (BAD[op]) { console.log(`${c}: ${BAD[op]} at ${i}`); fail = true; }
  }
  console.log(`${c}: ${b.length} bytes, ok`);
}
process.exit(fail ? 1 : 0);
