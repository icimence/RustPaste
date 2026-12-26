"use strict";
const $ = (selector,parent=document) => parent.querySelector(selector);
const root=document.documentElement, deck=$("#deck"), boards=$("#boards"), query=$("#query");
const rail=$("#rail"), lane=$("#lane"), menus=$("#menus"), modal=$("#modal"), pop=$("#pop");
const desktop = window.__TAURI__;
const native = !!desktop;
const stackView = !!window.RUSTPASTE_STACK || new URLSearchParams(location.search).has("stack");
const api = (command,args) => desktop.core.invoke(command,args);
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
const theme = window.matchMedia("(prefers-color-scheme: dark)");
const selection = new Core.Selection();
const cache = new Map();
const defaultPrefs = {
  lang:"zh", theme:"system", keep:30, size:0, direct:true, plain:false, screen:true, previews:false, ocr:true,
  confidential:true, transient:true, ignored:["1password.exe","bitwarden.exe","keepass.exe","keepassxc.exe"],
  shortcut:"Ctrl+Alt+V", stackKey:"Ctrl+Alt+C", nextBoard:"Ctrl+ArrowRight", prevBoard:"Ctrl+ArrowLeft",
  quick:"Ctrl", plainKey:"Shift", startup:false, device:"Windows"
};
let prefs={...defaultPrefs};
let state={
  needsSetup:false, apps:{}, boards:[], devices:[], total:0, target:"", listener:false, shortcut:false,
  stackShortcut:false, undo:false, unlocked:false, recording:false, pausedUntil:0
};
let activeBoard="", tags=[], searching=false, numbers=false, drag=null;
let metrics, version=0, fetchId=0, renderId=0, noticeId, visibleFrame=0;
const tr=(zh,en)=>prefs.lang==="en"?en:zh;
const kindNames=()=>({text:tr("文本","Text"),image:tr("图像","Image"),link:tr("链接","Link"),file:tr("文件","File"),color:tr("颜色","Color")});
const boardOf=id=>state.boards.find(b=>b.id===id);
const currentItem=()=>cache.get(selection.current);
const keys=s=>s.replaceAll("+"," + ").replace("ArrowLeft","←").replace("ArrowRight","→").replace("ArrowUp","↑").replace("ArrowDown","↓");
const scrollBehavior=()=>reduced.matches?"instant":"smooth";
const rangeText=n=>prefs.lang==="en" ? n.toLocaleString("en-US")+(n===1?" character":" characters") : n.toLocaleString("zh-CN")+" 个字符";
function el(name,cls,text) {
  const node=document.createElement(name);
  if(cls)node.className=cls;
  if(text!==undefined)node.textContent=text;
  return node;
}
function button(label,action,cls,svg) {
  const b=el("button",cls);
  b.type="button";
  if (svg) b.append(icon(svg));
  if (label) b.append(label);
  if (action) b.onclick=action;
  return b;
}
function iconBtn(svg,title,action) {
  const b=button("",action,"round",svg);
  b.setAttribute("aria-label",title); b.title=title;
  return b;
}
function dot(board) {
  const d=el("span","dot"+(board.shared?" shared":""));
  d.style.setProperty("--dot",board.color);
  if(board.locked)d.append(icon(state.unlocked?"unlock":"lock"));
  return d;
}
function notice(value) {
  const n=$("#notice");
  n.textContent=String(value);
  n.hidden=false;
  clearTimeout(noticeId);
  noticeId=setTimeout(()=>{n.hidden=true;},3200);
}
function report(error) {
  const message=typeof error==="string"?error:tr("操作失败，请重试","The operation failed. Please try again.");
  if(modal.open) {
    const status=$(".dialog-error",modal)||el("p","dialog-error");
    status.textContent=message;
    if(!status.isConnected)modal.append(status);
  } else notice(message);
}
window.addEventListener("unhandledrejection",event=>report(event.reason));
function setStyle(node,values) {
  for(const [k,v] of Object.entries(values)) node.style.setProperty("--"+k, typeof v==="number"?v+"px":v);
}
function layout() {
  root.classList.toggle("dark", prefs.theme==="dark"||(prefs.theme==="system" && theme.matches));
  if(stackView) return;
  const old=metrics;
  metrics=Core.layout(innerWidth,innerHeight,prefs.size);
  const {side,gap,inset,toolbar,compact,step}=metrics;
  setStyle(root,{side,gap,inset,bar:toolbar,"card-radius":Core.clamp(side*.0625,12,24),ring:Core.clamp(side*.0165,3,5)});
  setStyle(deck,{safe:Math.max(56,$(".end").offsetWidth+20)});
  if(old && old.compact!==compact) invalidateCards();
  deck.classList.toggle("compact-mode",compact);
  if(old && old.step!==step) {
    const scroll=rail.scrollLeft/old.step;
    invalidateCards();
    lane.style.width=(selection.ids.length*step+gap)+"px";
    rail.scrollLeft=scroll*step;
  }
  scheduleRender();
  syncFrame();
}
function syncFrame() {
  if (!native || stackView || visibleFrame) return;
  visibleFrame=requestAnimationFrame(()=>{
    visibleFrame=0;
    const rects=[];
    for(const node of [deck,pop,modal,stackRoot,...menus.children]) {
      if(node.hidden || !node.offsetWidth || (node===modal && !modal.open))continue;
      const panel=node===deck;
      const rect=panel ? {x:node.offsetLeft,y:node.offsetTop,width:node.offsetWidth,height:node.offsetHeight} : node.getBoundingClientRect();
      rects.push({x:rect.x,y:rect.y,width:rect.width,height:rect.height,radius:parseFloat(getComputedStyle(node).borderTopLeftRadius)||14});
    }
    if(rects.length) api("frame",{rects}).catch(report);
  });
}
function applyLanguage() {
  root.lang=prefs.lang==="en"?"en":"zh-CN";
  const set=(id,title)=>{const n=$(id);n.title=title;n.setAttribute("aria-label",title)};
  set("#search-toggle",tr("搜索","Search")+" (Ctrl + F)");
  set("#add-board",tr("新建收藏板","New Pinboard")+" (Ctrl + Shift + N)");
  set("#more",tr("更多","More"));
  set("#reset-search",tr("清除搜索","Clear search"));
  set("#filters",tr("筛选条件","Search filters")+" (Ctrl + F)");
  query.placeholder=tr("搜索","Search");
  query.setAttribute("aria-label",tr("搜索历史和收藏板","Search history and pinboards"));
}
function renderBar() {
  applyLanguage();
  const status=$("#status");
  const warning=(!state.shortcut || !state.listener) && native;
  status.hidden=state.recording && !warning;
  status.textContent=!state.recording?tr("已暂停","Paused"):tr("检查设置","Settings");
  status.title=!state.listener?tr("无法注册剪贴板通知","Clipboard notifications unavailable"):!state.shortcut?tr("快捷键被占用","Shortcut unavailable"):tr("继续记录","Resume");
  status.onclick=()=> !state.recording?pause(0):settings("keys");
  const lastScroll=boards.scrollLeft;
  boards.replaceChildren();
  for (const board of [{id:"",title:tr("剪贴板","Clipboard")},...state.boards]) {
    const b=button("",()=>switchBoard(board.id),"board");
    b.title=board.title; b.dataset.id=board.id;
    b.classList.toggle("active",!searching && board.id===activeBoard);
    b.setAttribute("aria-pressed",String(!searching && board.id===activeBoard));
    b.setAttribute("aria-label",board.title);
    b.append(board.id?dot(board):icon("history"),el("span","board-title",board.title));
    b.oncontextmenu=e=>{e.preventDefault();boardMenu(board,e.clientX,e.clientY);};
    if(board.id) bindBoardDrag(b,board);
    boards.append(b);
  }
  boards.scrollLeft=lastScroll;
  deck.classList.toggle("searching",searching);
  $("#search").hidden=!searching;
  if (searching) renderTags();
  layout();
}
async function manifest() {
  const id=++version;
  const next=await api("snapshot");
  if (id!==version) return false;
  prefs={...defaultPrefs,...next.prefs};
  state={...state,...next};
  if (activeBoard && !boardOf(activeBoard)) activeBoard="";
  return true;
}
function resetQuery() {
  tags=[];query.value="";searching=false;
}
async function refresh({reset=false,focus=null,bar=true}={}) {
  if(bar) {
    if(!await manifest())return;
    renderBar();
  }
  await list(reset,focus);
}
function clearCards() {
  invalidateCards();
  cache.clear();
}
function invalidateCards() {
  for(const child of lane.children) releaseImage(child);
  lane.replaceChildren();
}
function lockedHere(){
  return !searching && boardOf(activeBoard)?.locked && !state.unlocked;
}
async function list(reset=false,focus=null) {
  const id=++fetchId;
  const q={board:activeBoard,search:searching,text:query.value,tags:tags.map(({type,value,after,before})=>({type,value,after,before}))};
  const result=lockedHere()?{items:[],ids:[]}:await api("browse",{q});
  if(id!==fetchId) return;
  clearCards();
  for (const item of result.items) cache.set(item.id,item);
  selection.setIds(result.ids,!reset,focus);
  if (reset) rail.scrollLeft=0;
  lane.style.width=(result.ids.length*metrics.step+metrics.gap)+"px";
  renderEmpty();
  if (focus || reset) reveal(selection.index,"instant");
  else if (!reset && selection.index>=0 && rail.scrollLeft>rail.scrollWidth-rail.clientWidth) rail.scrollLeft=rail.scrollWidth-rail.clientWidth;
  await renderLane();
}
function renderEmpty() {
  const box=$("#empty");
  box.replaceChildren();
  box.hidden=!!selection.ids.length;
  box.classList.toggle("locked",!!lockedHere());
  rail.setAttribute("aria-label",searching ? tr("搜索结果","Search results") : boardOf(activeBoard)?.title || tr("剪贴板","Clipboard"));
  if(box.hidden)return;
  if(lockedHere()) {
    box.append(icon("finger"),el("strong","",tr("“"+boardOf(activeBoard).title+"”已锁定","“"+boardOf(activeBoard).title+"” is Locked")),
      button(tr("使用 Windows Hello 解锁","Unlock with Windows Hello"),()=>verifyBoard(activeBoard)));
  } else if(searching) {
    box.append(icon("search"),el("strong","",tr("没有匹配的内容","No results")),tr("更换关键词或移除筛选条件。","Try another search or remove a filter."));
  } else if(activeBoard) {
    box.append(icon("pin"),el("strong","",tr("空收藏板","Empty Pinboard")),tr("将卡片拖到板名上，或新建一条文本。","Drag a card onto this pinboard or create a text item."),
      button(tr("新建文本","New Text Item"),()=>editItem()));
  } else if (!state.recording) {
    box.append(icon("pause"),el("strong","",tr("记录已暂停","Recording is paused")),button(tr("继续记录","Resume"),()=>pause(0)));
  } else {
    box.append(icon("paste"),el("strong","",tr("剪贴板历史为空","Your clipboard is empty")),tr("复制文字、链接、图像或文件后，会显示在这里。","Copy text, links, images or files to see them here."));
  }
}
function releaseImage(node) {
  for(const image of node.querySelectorAll("img[data-object]")) URL.revokeObjectURL(image.src);
}
async function loadPicture(parent, item, full=false) {
  const data=await api("picture",{id:item.id,full});
  if (!parent.isConnected || !data.byteLength) return;
  const image=new Image();
  image.alt=item.title || "";
  image.dataset.object="true";
  image.src=URL.createObjectURL(new Blob([data]));
  if(full || item.kind==="file")image.className="contain";
  parent.replaceChildren(image);
}
function visual(item, full=false) {
  const box=el("div","preview-art");
  if (item.kind==="file"&&!item.hasImage) {
    const info=el("div","file-info");
    const file=el("div","file-tile");
    const name=item.text.split(/[\r\n]/)[0].split(/[\\/]/).at(-1);
    file.append(icon(item.folder?"folder":"file"),item.folder?"":name.includes(".")?name.split(".").at(-1).slice(0,6).toUpperCase():"");
    info.append(file,el("span","",item.text.split(/\r?\n/).length>1?tr(item.count+" 个文件",item.count+" files"):name));
    box.append(info);
  } else {
    if(item.kind==="link") {
      const placeholder=el("div","web-placeholder");
      placeholder.append(icon("link"));
      box.append(placeholder);
    }
    if (item.hasImage) loadPicture(box,item,full).catch(()=>{});
  }
  return box;
}
function codePreview(box,text) {
  const re=/("(?:[^"\\]|\\.)*"|'[^'\n]*'|\b(?:let|mut|fn|pub|const|function|async|await|struct|if|else|return|true|false|use|import|export|class|def|var|impl|enum|type)\b)/g;
  for(const [i,part] of text.split(re).entries()) {
    if(i%2)box.append(el("span",/^["']/.test(part)?"literal":"keyword",part));
    else box.append(part);
  }
}
function createCard(item) {
  const card=el("article","card "+item.kind+"-card");
  card.id="c-"+item.id;
  card.dataset.id=item.id;
  card.setAttribute("aria-selected",String(selection.selected.has(item.id)));
  card.role="option";
  card.draggable=true;
  const source=state.apps[item.app];
  const board=!searching && boardOf(activeBoard);
  const headColor=board?.color || source?.color || "#0088ff";
  setStyle(card,{head:headColor});
  card.classList.toggle("in-board",!!board);
  card.classList.toggle("compact",metrics.compact);
  const head=el("div","card-head");
  const title=el("div","card-title",item.title||kindNames()[item.kind]);
  const age=el("time","age",Core.relative(item.time,metrics.compact,prefs.lang==="en"));
  age.title=new Date(item.time).toLocaleString();
  head.append(title,age,sourceBadge(source));
  const body=el("div","card-body");
  const text=item.text || "";
  if (item.kind==="color") {
    const color="#"+text.trim().replace(/^#/,"").toUpperCase();
    const swatch=el("div","swatch",color);
    swatch.style.backgroundColor=color;
    swatch.style.color=Core.inkFor(color);
    if(metrics.compact)head.style.color=swatch.style.color;
    body.append(swatch);
  } else if (item.kind==="text") {
    const preview=el("div","text-body");
    const code=/^(?:fn |pub fn |def |const |var |class |import |function |impl |#include |SELECT |let |async function )/.test(text.trim());
    if (code) { card.classList.add("syntax");codePreview(preview,text.slice(0,1024)); }
    else if (item.html) preview.append(safeRich(item.html));
    else preview.textContent=text.slice(0,1024);
    body.append(preview,el("div","count",rangeText(item.count)));
  } else if (item.kind==="link") {
    const url=text.trim().replace(/^https?:\/\//i,"").replace(/\/$/,"");
    const caption=el("div","caption");
    caption.append(el("strong","",item.caption||url.split("/")[0]),el("span","",url));
    body.append(visual(item),caption);
  } else {
    body.append(visual(item));
    if (item.width && item.height) body.append(el("div","dimensions",item.width+" × "+item.height));
  }
  card.append(head,body,el("div","number"));
  bindCard(card,item,title);
  return card;
}
async function renderLane() {
  if (!metrics || stackView) return;
  const token=++renderId;
  const {step,gap}=metrics;
  const ids=selection.ids;
  const [start,end]=Core.visibleSlice(rail.scrollLeft,rail.clientWidth,step,ids.length);
  const toLoad=ids.slice(start,end).filter(id=>!cache.has(id));
  if(toLoad.length) {
    const items=await api("cards",{ids:toLoad});
    if(token!==renderId)return;
    for(const item of items) cache.set(item.id,item);
  }
  const keep=new Set(ids.slice(start,end));
  for(const node of [...lane.children]) {
    if(node.classList.contains("drop-marker")) continue;
    if(!keep.has(node.dataset.id)){releaseImage(node);node.remove();}
  }
  const added=[];
  for(let i=start;i<end;i++) {
    const id=ids[i],item=cache.get(id);
    if(!item || document.getElementById("c-"+id)) continue;
    const node=createCard(item);
    node.style.left=gap+step*i+"px";
    node.setAttribute("aria-posinset",i+1);
    node.setAttribute("aria-setsize",ids.length);
    lane.append(node);
    added.push(node);
  }
  for (const node of added) {
    const box=$(".text-body",node);
    if (box && box.scrollHeight>box.clientHeight+1) node.classList.add("fades");
  }
  updateSelection();
}
function scheduleRender() {
  if (scheduleRender.pending) return;
  scheduleRender.pending=requestAnimationFrame(()=>{scheduleRender.pending=0;renderLane();});
}
function updateSelection() {
  const from=quickStart();
  for(const card of lane.querySelectorAll(".card")) {
    const i=Number(card.getAttribute("aria-posinset"))-1;
    card.setAttribute("aria-selected",String(selection.selected.has(card.dataset.id)));
    const number=$(".number",card);
    const n=numbers && i>=from && i<from+9 ? String(i-from+1) : "";
    if(number.textContent!==n) number.textContent=n;
  }
  if(selection.current) rail.setAttribute("aria-activedescendant","c-"+selection.current);
  else rail.removeAttribute("aria-activedescendant");
}
function quickStart(){return Math.max(0,Math.floor((rail.scrollLeft+metrics.side*.5)/metrics.step));}
function reveal(i,behavior=scrollBehavior()) {
  if(i<0)return;
  const from=metrics.step*i,to=from+metrics.step+metrics.gap;
  if(rail.scrollLeft>from+1) rail.scrollTo({left:from,behavior});
  else if(to>rail.scrollLeft+rail.clientWidth+1)rail.scrollTo({left:to-rail.clientWidth,behavior});
}
function select(i,extend=false,toggle=false,scroll=true) {
  selection.pick(i,extend,toggle);
  updateSelection();
  if(scroll) reveal(selection.index);
}
