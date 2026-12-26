import { readFileSync } from "node:fs";
import { homedir } from "node:os";

const files = process.argv.slice(2);
if (!files.length) throw Error("Expected an executable");
for (const path of files) {
  const bytes = readFileSync(path);
  if (!bytes.subarray(0, 2).equals(Buffer.from("MZ"))) throw Error("Not a Windows application");
  const pe = bytes.readUInt32LE(0x3c);
  if (bytes.readUInt32LE(pe) !== 0x4550 || bytes.readUInt16LE(pe + 4) !== 0x8664)
    throw Error("Expected a Windows x64 executable");
  const controls = bytes.indexOf('name="Microsoft.Windows.Common-Controls"');
  if (controls === -1 || !bytes.subarray(controls, controls + 160).includes('version="6.0.0.0"'))
    throw Error("Missing Common Controls 6 application manifest");
  const forbidden = new Set(
    [
      homedir(),
      process.cwd(),
      process.env.CARGO_HOME,
      "tests/web/host",
      "demo.js",
      "samples.png",
      "rustpaste.test/",
      "BEGIN PRIVATE KEY",
      "github_pat_",
    ].filter(Boolean),
  );
  for (const value of forbidden)
    for (const separator of ["\\", "/"]) {
      const normalized = value.replaceAll("\\", separator);
      for (const encoding of ["utf8", "utf16le"]) {
        if (bytes.includes(Buffer.from(normalized, encoding)))
          throw Error("Local source path or testing artifact in release");
      }
    }
  console.log("Windows x64 binary passed manifest, local-path and fixture checks.");
}
