"use strict";
// Local stroke artwork. Never interpolate clipboard data into SVG markup.
const art = {
  search:'<circle cx="10.2" cy="10.2" r="7.4"/><path d="m15.7 15.7 5.2 5.2"/>',
  history:'<path d="M2 10h4M2 10l2-4m-1.9 4A9 9 0 1 1 4 17M12 7v5l3.5 2.5"/>',
  plus:'<path d="M4 12h16M12 4v16"/>',
  minus:'<path d="M4 12h16"/>',
  close:'<path d="m5 5 14 14M5 19 19 5"/>',
  cancel:'<circle fill="currentColor" stroke="none" cx="12" cy="12" r="10"/><path stroke="var(--paper)" d="m8.5 8.5 7 7m-7 0 7-7"/>',
  filter:'<path d="M2.5 6H22M6 12h13M9 18h7"/>',
  more:'<g fill="currentColor" stroke="none"><circle cx="4.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19.5" cy="12" r="1.7"/></g>',
  check:'<path d="m4 12 5 5L20 5"/>',
  next:'<path d="m9 5 7 7-7 7"/>',
  down:'<path d="m5 9 7 7 7-7"/>',
  text:'<path d="M3.5 8V4.5h17V8M12 5v14m-4 0h8"/>',
  link:'<path d="m10 14 4-4m-3-3 3-3a4.3 4.3 0 0 1 6 6l-3 3M7 11l-3 3a4.3 4.3 0 0 0 6 6l3-3"/>',
  image:'<rect x="2" y="3.5" width="20" height="17" rx="3"/><circle cx="8" cy="9" r="1.6"/><path d="m3 18 5-5 3.5 3.5 5-6L22 16"/>',
  file:'<path d="M5 2h9l5 5v15H5zm9 1v5h5M8 13h8m-8 4h5"/>',
  color:'<path d="M17 14a5 5 0 0 1-5 5H8l-3 2-2-2 2-3v-3l7-7m-2-2 10 10m-7-7 4-4a2.9 2.9 0 0 1 4 4l-4 4"/>',
  copy:'<rect x="8" y="7" width="12" height="14" rx="2"/><path d="M5 17H4a1 1 0 0 1-1-1V4a2 2 0 0 1 2-2h9a1 1 0 0 1 1 1v1"/>',
  paste:'<rect x="9" y="9" width="12" height="13" rx="2"/><path d="M6 18H3V4h4m6 0h4v2M7 2h6v4H7z"/>',
  plain:'<path d="M2 5h20M2 10h14M2 15h19M2 20h10"/>',
  trash:'<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  edit:'<path d="M3 21l1-4L18 3l3 3L7 20zm12-15 3 3"/>',
  rename:'<rect x="2" y="6" width="20" height="12" rx="3"/><path d="M6 12h1m3 0h1m3-3h3m-1.5 0v6m-1.5 0h3"/>',
  pin:'<path d="M6 3h12l-2 5v2l3 3v1H5v-1l3-3V8zM12 14v7"/>',
  unpin:'<path d="M8 3h10l-2 5v2M14 14H5v-1l3-3V8M12 14v7M2 2l20 20"/>',
  preview:'<path d="M1.5 12Q12-3 22.5 12 12 27 1.5 12Z"/><circle cx="12" cy="12" r="3.5"/>',
  open:'<path d="M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h7M10 14 21 3m-7 0h7v7"/>',
  share:'<path d="M12 15V2M7 7l5-5 5 5m-9 3H4v11h16V10h-4"/>',
  save:'<path d="M12 2v13m-5-5 5 5 5-5M3 15v6h18v-6"/>',
  calendar:'<rect x="3" y="4" width="18" height="17" rx="3"/><path d="M7 2v4m10-4v4M3 9h18M8 13h.1m4 0h.1m4 0h.1M8 17h.1m4 0h.1"/>',
  device:'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M2 20h20"/>',
  apps:'<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="M9.5 4 10 2h4l.5 2 2 .8 2.1-1 2.7 3-1.1 2 .8 2 1.5.4v3.2l-2.1.5-.9 1.9.8 2-2.7 2.2-2-.9-2 .6-.6 1.3h-3l-.6-2-2-.8-1.9.9-2.8-2.7.9-2-.9-1.9-1.7-.4V10l2-.5.9-2-.8-1.8 2.6-2.6 2 .9Z"/>',
  clock:'<circle cx="12" cy="12" r="9.5"/><path d="M12 6v6l4 2"/>',
  pause:'<path stroke-width="3.5" d="M8 5v14m8-14v14"/>',
  play:'<path d="M6 4v16l13-8z" fill="currentColor"/>',
  power:'<path d="M12 2v10M6 5a9 9 0 1 0 12 0"/>',
  stack:'<path d="m12 3 10 5-10 5L2 8zm-10 9 10 5 10-5M2 16l10 5 10-5"/>',
  reverse:'<path d="M7 21V3L3 7m4-4 4 4m6-4v18l-4-4m4 4 4-4"/>',
  undo:'<path d="M4 10h9a6 6 0 1 1 0 12h-2M9 4l-6 6 6 6"/>',
  rotate:'<path d="M5 8a8 8 0 1 1-1 7M5 3v5h5"/>',
  lock:'<rect x="4.5" y="10" width="15" height="12" rx="3"/><path d="M8 10V6a4 4 0 1 1 8 0v4m-4 5v2"/>',
  unlock:'<rect x="4.5" y="10" width="15" height="12" rx="3"/><path d="M8 10V6a4 4 0 1 1 8 0m-4 9v2"/>',
  finger:'<path d="M2.5 12a9.5 9.5 0 0 1 19 0M4 17c2-2 1-4 2-7a6.4 6.4 0 0 1 12 0c1 2-1 5 1 9M7 20c2-3 1.5-5 2-9a3 3 0 0 1 6 .2c0 4-.3 7 1.6 10M12 12c0 3-.4 7-2 10"/>',
  key:'<rect x="1" y="5" width="22" height="14" rx="3"/><path d="M5 9h.2m3 0h.2m3 0h.2m3 0h.2m3 0h.2M5 12h.2m3 0h.2m3 0h.2m3 0h.2m3 0h.2M8 15h8"/>',
  user:'<circle cx="12" cy="8" r="4"/><path d="M4 20a8 7 0 0 1 16 0z"/>',
  folder:'<path d="M2 5a1 1 0 0 1 1-1h6l2 2h10a1 1 0 0 1 1 1v12H2zM2 9h20"/>',
  cloud:'<path d="M6 18a4.5 4.5 0 0 1-.1-9A6.5 6.5 0 0 1 18 8a5 5 0 1 1 0 10z"/>',
  info:'<circle cx="12" cy="12" r="10"/><path d="M12 11v6m0-11v.5"/>',
  scan:'<path d="M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5m4-7h10m-10 3h10m-10 3h7"/>',
  grip:'<path d="M9 5v.5M15 5v.5M9 12v.5M15 12v.5M9 19v.5M15 19v.5" stroke-width="3"/>',
  filterPin:'<circle cx="12" cy="12" r="8" stroke="none" fill="currentColor"/>',
  plusSquare:'<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M7 12h10M12 7v10"/>'
};
function icon(key) {
  const el = document.createElementNS("http://www.w3.org/2000/svg","svg");
  el.setAttribute("viewBox","0 0 24 24");
  el.setAttribute("aria-hidden","true");
  el.classList.add("glyph");
  el.innerHTML = Object.hasOwn(art, key) ? art[key] : "";
  return el;
}
document.querySelectorAll("[data-icon]").forEach(el => el.append(icon(el.dataset.icon)));

const brand = {
  rustpaste:'<rect width="64" height="64" fill="#5057de"/><rect x="12" y="12" width="30" height="34" rx="5" fill="#aebfff"/><rect x="22" y="21" width="30" height="34" rx="5" fill="white" stroke="#5057de" stroke-width="5" paint-order="stroke"/><path d="M30 33h14m-14 9h8" stroke="#5057de" stroke-width="4" stroke-linecap="round"/>'
};
function sourceBadge(source, className = "app-icon") {
  const box = document.createElement("span");
  box.className = className;
  if (source?.icon?.startsWith("data:image/png;base64,")) {
    const image = document.createElement("img");
    image.src = source.icon;
    image.alt = "";
    box.append(image);
    box.classList.add("native-icon");
  } else if (Object.hasOwn(brand, source?.icon)) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 64 64");
    svg.innerHTML = brand[source.icon];
    box.append(svg);
  } else {
    box.textContent = (source?.label || "W").slice(0,1).toUpperCase();
    box.classList.add("monogram");
  }
  box.title = source?.label || "";
  return box;
}
