import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const text = (path) => readFileSync(path, "utf8").replaceAll("\r", "").trim();
const modules = new Set([...Object.keys(JSON.parse(text("package.json")).dependencies), "tailwindcss"]);
const lines = ["RustPaste", text("LICENSE"), "beUI · https://beui.dev", text("web/beui/LICENSE")];
for (const name of modules) {
  const dir = join("node_modules", name);
  const pkg = JSON.parse(text(join(dir, "package.json")));
  const legal = readdirSync(dir).filter((f) => /^license(\.md|\.txt|[-_]MIT)?$/i.test(f));
  if (!legal.length) throw Error("No license for " + name);
  lines.push(name + " " + pkg.version, ...legal.map((file) => text(join(dir, file))));
  for (const other of Object.keys(pkg.dependencies || {})) modules.add(other);
}
writeFileSync("web/NOTICE.txt", lines.join("\n\n") + "\n");
