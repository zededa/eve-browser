// Make an EVEK_PASSWORD_HASH for the site login. Reads the password from
// stdin (so it never lands in shell history or a process list):
//   node web/hash-password.mjs            (prompts; input hidden on a TTY)
//   printf %s "$PW" | node web/hash-password.mjs
import { randomBytes, scryptSync } from "node:crypto";

async function readPassword() {
  if (!process.stdin.isTTY) {
    let s = "";
    for await (const c of process.stdin) s += c;
    return s.replace(/\r?\n$/, "");
  }
  process.stderr.write("Site password: ");
  process.stdin.setRawMode(true);
  let s = "";
  for await (const c of process.stdin) {
    for (const ch of c.toString()) {
      if (ch === "\r" || ch === "\n") { process.stdin.setRawMode(false); process.stderr.write("\n"); return s; }
      if (ch === "\u0003") process.exit(130);
      if (ch === "\u007f") s = s.slice(0, -1); else s += ch;
    }
  }
  return s;
}

const pw = await readPassword();
if (pw.length < 10) { console.error("use at least 10 characters"); process.exit(1); }
const salt = randomBytes(16);
console.log(`scrypt$${salt.toString("base64")}$${scryptSync(pw, salt, 32).toString("base64")}`);
process.exit(0);
