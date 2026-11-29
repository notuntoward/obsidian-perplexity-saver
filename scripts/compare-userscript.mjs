import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { fileURLToPath } from "node:url";

const referencePath = fileURLToPath(new URL("../browser-userscript/perplexity-obsidian-exporter-direct.user.js", import.meta.url));

function readScript(path, label) {
  try {
    const bytes = readFileSync(path);
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { bytes, text };
  } catch (error) {
    throw new Error(`Could not read or decode ${label} userscript as UTF-8: ${error.message}`);
  }
}

function syntaxStatus(source) {
  try {
    new Script(source);
    return "valid";
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return error.message === "Unexpected end of input" ? "unexpected end of input" : "invalid JavaScript";
  }
}

function normalize(source) {
  return source.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

if (process.argv.length !== 3) {
  console.error("Usage: node scripts/compare-userscript.mjs <installed-userscript-file>");
  process.exitCode = 2;
} else {
  try {
    const reference = readScript(referencePath, "repository");
    const installed = readScript(process.argv[2], "supplied");
    const result = {
      byteIdentical: reference.bytes.equals(installed.bytes),
      contentMatches: normalize(reference.text) === normalize(installed.text),
      repository: { sha256: sha256(reference.bytes), syntax: syntaxStatus(reference.text) },
      supplied: { sha256: sha256(installed.bytes), syntax: syntaxStatus(installed.text) },
    };
    console.log(JSON.stringify(result, null, 2));
    if (!result.contentMatches || result.repository.syntax !== "valid" || result.supplied.syntax !== "valid") {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
