// Treat every clipboard fragment as untrusted. Parse in an inert template,
// rebuild a small allowlist and never import links, images or event handlers.
const allowed = new Set(
  "p div span strong b i em s strike u del h1 h2 h3 br ol ul li pre code blockquote sub sup".split(" "),
);
const exclude = new Set(
  "script style template img video audio iframe input base link object form textarea noembed noscript meta".split(
    " ",
  ),
);
export function cleanRich(value: string): string {
  const t = document.createElement("template");
  t.innerHTML = value.slice(0, 2000000);
  let nodes = 0;
  function visit(node: Node, parent: HTMLElement, depth: number) {
    if (++nodes > 40000 || depth > 36) return;
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(node.nodeValue ?? "");
      return;
    }
    if (
      node.nodeType !== Node.ELEMENT_NODE ||
      (node as Element).namespaceURI !== "http://www.w3.org/1999/xhtml"
    )
      return;
    const original = node as HTMLElement;
    const name = original.localName;
    if (exclude.has(name)) return;
    const box = document.createElement(allowed.has(name) ? name : "span");
    const s = original.style;
    if (s.fontWeight === "bold" || Number(s.fontWeight) >= 600) box.style.fontWeight = "bold";
    if (s.fontStyle === "italic") box.style.fontStyle = "italic";
    if (/^(underline|line-through|underline line-through)$/.test(s.textDecorationLine))
      box.style.textDecorationLine = s.textDecorationLine;
    if (/^(#([a-f0-9]{3,8})|rgba?\([0-9, .%]+\))$/i.test(s.color)) box.style.color = s.color;
    if (/^(left|right|center|justify)$/.test(s.textAlign)) box.style.textAlign = s.textAlign;
    if (/^[0-9.]+(pt|px)$/.test(s.fontSize)) {
      const n = parseFloat(s.fontSize) * (s.fontSize.endsWith("pt") ? 4 / 3 : 1);
      box.style.fontSize = Math.min(48, Math.max(n, 9)) + "px";
    }
    if (/Georgia|Times New Roman|serif$/i.test(s.fontFamily) && !s.fontFamily.includes("sans-serif"))
      box.style.fontFamily = "Georgia, serif";
    if (/monospace|Consolas|Menlo|Courier/i.test(s.fontFamily))
      box.style.fontFamily = "Consolas, monospace";
    parent.append(box);
    for (const child of original.childNodes) visit(child, box, depth + 1);
  }
  const root = document.createElement("div");
  for (const node of t.content.childNodes) visit(node, root, 0);
  return root.innerHTML;
}
