import { readFileSync } from "node:fs";
import { homedir } from "node:os";

const files = process.argv.slice(2);
if (!files.length) throw Error("Expected an executable");
for (const path of files) {
  const bytes = readFileSync(path);
  if (!bytes.subarray(0, 2).equals(Buffer.from("MZ"))) throw Error("Not a Windows application");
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
  console.log("Windows binary passed local-path and fixture checks.");
}
