"use strict";
let menuOwner="", pendingMenu=0, editBoardId=null, actionBusy=false;
const row=(label,iconKey,run,hotkey="",extra={})=>({label,iconKey,run,hotkey,...extra});
const sub=(label,iconKey,children,extra={})=>({label,iconKey,children,...extra});
const divider=()=>({divider:true});
const menuOpen=()=>!!menus.childElementCount;
function closeMenu(from=0) {
  clearTimeout(pendingMenu);
  for(const menu of [...menus.children].slice(from)) menu.remove();
  if(!from) {
    menuOwner="";
    $("#more").classList.remove("active");
  }
  syncFrame();
}
function setMenuHover(menu,btn) {
  for(const b of menu.querySelectorAll(".hover")) b.classList.remove("hover");
  if(btn)btn.classList.add("hover");
}
function colorsRow(selected,onPick) {
  const colors=el("div","palette");
  for(const color of Core.colors) {
    const b=button("",()=>{closeMenu();onPick(color);},"paint",color===selected?"check":null);
    b.setAttribute("aria-label",color);
    b.style.background=color;
    colors.append(b);
  }
  return {node:colors};
}
function menuAt(x,y,items,{level=0,owner="",anchor=null,right=false,center=false}={}) {
  closeMenu(level);
  if(!level)menuOwner=owner;
  const menu=el("div","menu");
  menu.role="menu";
  if(owner==="suggest")menu.classList.add("suggest");
  let separated=true;
  for(const entry of items.filter(Boolean)) {
    if(entry.node) {menu.append(entry.node); separated=false;continue;}
    if(entry.divider) {
      if(!separated)menu.append(el("hr"));
      separated=true;continue;
    }
    separated=false;
    const child=entry.children;
    const b=button("",null,"menu-item");
    b.role="menuitem";
    b.disabled=!!entry.disabled;
    if(entry.danger) b.classList.add("destructive");
    b.append(entry.mark||icon(entry.iconKey));
    const label=el("span","menu-label",entry.label);
    b.append(label);
    if(entry.hotkey)b.append(el("span","shortcut",entry.hotkey));
    if(child)b.append(icon("next"));
    if(entry.checked)b.append(icon("check"));
    const expand=()=>{
      if(!b.isConnected||b.disabled)return;
      closeMenu(level+1);
      if(!child)return;
      const rect=b.getBoundingClientRect();
      menuAt(rect.right+4,rect.top-5,child(),{level:level+1,anchor:b});
    };
    b.onmouseenter=()=>{
      clearTimeout(pendingMenu);setMenuHover(menu,b);
      pendingMenu=setTimeout(expand,child?140:100);
    };
    b.onmouseleave=()=>{ if(!child)setMenuHover(menu,null); };
    b.onmousedown=e=>e.preventDefault();
    b.onclick=()=>{
      if(child){expand();return;}
      closeMenu();
      entry.run?.();
    };
    menu.append(b);
  }
  if(menu.lastChild?.tagName==="HR") menu.lastChild.remove();
  if(!menu.childElementCount)return;
  menus.append(menu);
  const {offsetWidth:w,offsetHeight:h}=menu;
  if(right)x-=w;
  if(center)x-=w/2;
  if(anchor && x+w>innerWidth-7) x=anchor.getBoundingClientRect().left-w-4;
  menu.style.left=Core.clamp(x,6,innerWidth-w-6)+"px";
  menu.style.top=Core.clamp(y,6,innerHeight-h-6)+"px";
  syncFrame();
  return menu;
}
function menuBy(button,items,owner="",right=false) {
  const r=button.getBoundingClientRect();
  return menuAt(right?r.right:r.left, r.bottom+3,items,{right,owner});
}
function menuKey(key) {
  const m=menus.lastChild;
  if(!m)return false;
  const choices=[...m.querySelectorAll(".menu-item:enabled")];
  let idx=choices.findIndex(n=>n.classList.contains("hover"));
  const suggest=menuOwner==="suggest";
  if(key==="Escape") {
    closeMenu(menus.childElementCount-1);
    return true;
  }
  if(key==="ArrowLeft"&&menus.childElementCount>1) {
    closeMenu(menus.childElementCount-1);return true;
  }
  if(!choices.length)return false;
  if(key==="ArrowDown"||key==="ArrowUp") {
    idx=idx<0?(key==="ArrowDown"?0:choices.length-1):(idx+(key==="ArrowDown"?1:-1)+choices.length)%choices.length;
    setMenuHover(m,choices[idx]);choices[idx].scrollIntoView({block:"nearest"});return true;
  }
  if(idx>=0 && (key==="Enter"||(key==="ArrowRight" && !suggest))) {
    choices[idx].click();return true;
  }
  return false;
}
function pauseMenu() {
  const intervals=[[15,"15 分钟","15 min"],[30,"30 分钟","30 min"],[60,"1 小时","1 hour"],[180,"3 小时","3 hours"],[-1,"手动恢复","Until resumed"]];
  return [!state.recording && row(tr("继续记录","Resume"),"play",()=>pause(0),"Ctrl T"),...intervals.map(([n,zh,en])=>row(tr(zh,en),"clock",()=>pause(n)))];
}
async function pause(minutes) {
  await api("pause",{minutes});
  await refresh();
  notice(minutes===0?tr("已继续记录","Recording resumed"):tr("记录已暂停","Recording paused"));
}
function showMore() {
  if(menuOwner==="main"){closeMenu();return;}
  menuBy($("#more"),[
    row(tr("新建文本","New Text Item"),"plusSquare",()=>editItem(),"Ctrl N"),
    row(tr("新建收藏板","New Pinboard"),"plus",()=>beginBoard(),"Ctrl ⇧ N"),
    divider(),
    row(tr("创建粘贴栈","Create Stack"),"stack",()=>createStack(),keys(prefs.stackKey)),
    row(tr("撤销","Undo"),"undo",undoAction,"Ctrl Z",{disabled:!state.undo}),
    state.unlocked && row(tr("锁定所有收藏板","Lock Pinboards"),"lock",lockAll,"Ctrl ⇧ L"),
    divider(),
    sub(state.recording ? tr("暂停记录","Pause") : tr("已暂停","Paused"),"pause",pauseMenu),
    row(tr("设置…","Settings…"),"settings",()=>settings("general"),"Ctrl ,"),
    row(tr("键盘快捷键","Keyboard Shortcuts"),"key",()=>settings("keys")),
    row(tr("关于 RustPaste","About RustPaste"),"info",()=>settings("about")),
    divider(),
    row(tr("隐藏","Hide"),"down",dismiss,"Esc"),
    native && row(tr("退出 RustPaste","Quit RustPaste"),"power",()=>api("quit"),"Ctrl Q")
  ],"main",true);
  $("#more").classList.add("active");
}
function showIn(board,id) { return switchBoard(board,id,true); }
function pinMenu(ids) {
  const current=cache.get(ids[0]);
  return [
    ...state.boards.map(b=>row(b.title,null,()=>pinItems(ids,b.id),"",{mark:dot(b),checked:ids.length===1 && current?.board===b.id})),
    divider(),
    !activeBoard && current?.board && row(tr("取消固定","Unpin"),"unpin",()=>pinItems(ids,"")),
    row(tr("新建收藏板","Create Pinboard"),"plus",()=>beginBoard(null,ids))
  ];
}
function cardMenu(x,y) {
  const ids=selection.idsInOrder(), item=currentItem(), single=ids.length===1;
  if(!item)return;
  const target=state.target && prefs.direct;
  const canOpen=["link","file"].includes(item.kind);
  const board=boardOf(item.board);
  const isPrivate=board?.locked;
  const canText=ids.length>1 || ["link","text","color","file"].includes(item.kind) || !!item.ocr;
  const pasteLabel=target?tr("粘贴至 ","Paste to ")+state.target:tr("复制到剪贴板","Copy to Clipboard");
  const jump=single && ((item.board && (searching || activeBoard!==item.board)) || (item.history && (searching || activeBoard)));
  menuAt(x,y,[
    jump && item.board && (searching||activeBoard!==item.board) && row(tr("在“"+board?.title+"”中显示","Show in "+board?.title),"history",()=>showIn(item.board,item.id),"Ctrl G"),
    jump && item.history && (searching||activeBoard) && row(tr("在剪贴板中显示","Show in Clipboard"),"history",()=>showIn("",item.id),!item.board||activeBoard===item.board?"Ctrl G":""),
    single && canOpen && row(tr("打开","Open"),"open",()=>openItem(item),"Ctrl O"),
    divider(),
    row(pasteLabel,"paste",()=>choose(true),"↵"),
    canText && row(tr("以纯文本粘贴","Paste as Plain Text"),"plain",()=>choose(true,true),prefs.plainKey+" ↵"),
    single && item.kind==="image" && row(tr("以文件粘贴","Paste as File"),"file",()=>choose(true,false,true)),
    row(tr("复制","Copy"),"copy",()=>choose(false),"Ctrl C"),
    !isPrivate && row(tr("创建粘贴栈","Create Stack"),"stack",()=>createStack(),keys(prefs.stackKey)),
    divider(),
    single && item.kind!=="file" && row(tr("编辑","Edit"),"edit",()=>editItem(item),"Ctrl E"),
    single && row(tr("重命名","Rename"),"rename",()=>renameItem(item),"Ctrl R"),
    row(tr("删除","Delete"),"trash",()=>deleteSelected(),"Del"),
    divider(),
    sub(tr("固定到","Pin"),"pin",()=>pinMenu(ids)),
    divider(),
    single && row(tr("快速查看","Quick Look"),"preview",()=>preview(item),tr("空格","Space")),
    single && !isPrivate && sub(tr("分享","Share"),"share",()=>shareMenu(item))
  ],{owner:"card"});
}
function boardMenu(board,x,y) {
  if(!board.id) {
    menuAt(x,y,[row(tr("清空历史记录…","Erase History…"),"trash",eraseHistory)],{owner:"board"});
    return;
  }
  menuAt(x,y,[
    row(tr("重命名","Rename"),"rename",()=>beginBoard(board)),
    !board.locked && native && row(tr("共享收藏板…","Share Pinboard…"),"share",()=>shareBoard(board)),
    !board.shared && native && row(board.locked ? tr("移除锁定…","Remove Lock…"):tr("使用 Windows Hello 锁定…","Lock with Windows Hello…"),board.locked?"unlock":"lock",()=>setBoardLock(board)),
    board.locked && state.unlocked && row(tr("立即锁定","Lock Now"),"lock",lockAll,"Ctrl ⇧ L"),
    divider(),
    row(tr("删除收藏板…","Delete Pinboard…"),"trash",()=>deleteBoard(board),"",{danger:true}),
    divider(),colorsRow(board.color,color=>mutate({op:"board",board:board.id,title:board.title,color}))
  ],{owner:"board"});
}
async function mutate(action,opts={}) {
  const result=(await api("change",{action}))||{};
  if(opts.after)opts.after(result);
  await refresh({focus:result.focus||null,reset:!!opts.reset});
  return result;
}
async function switchBoard(id,focus=null,jump=false) {
  closeMenu(); closePop(false);
  resetQuery(); activeBoard=id;
  renderBar();
  await list(true,focus);
  rail.focus({preventScroll:true});
  $(".board.active")?.scrollIntoView({block:"nearest",inline:"nearest",behavior:scrollBehavior()});
  if(focus && jump)document.getElementById("c-"+focus)?.classList.add("marquee");
}
function stepBoard(direction) {
  const all=["",...state.boards.map(b=>b.id)];
  switchBoard(all[(all.indexOf(activeBoard)+direction+all.length)%all.length]);
}
function beginBoard(existing=null,pending=[]) {
  closeMenu(); closePop(false);
  if(searching){ resetQuery();renderBar();list(true); }
  const id=existing?.id||"";
  editBoardId=id;
  const spot=el("label","board-edit");
  let color=existing?.color||Core.colors.find(c=>!state.boards.some(b=>b.color===c))||Core.colors[state.boards.length%Core.colors.length];
  const colorBtn=button("",()=>menuBy(colorBtn,[colorsRow(color,c=>{color=c;paint();input.focus();})],"color",true));
  const paint=()=>colorBtn.replaceChildren(dot({color}));
  paint();
  const input=el("input");
  input.placeholder=tr("新建收藏板","New Pinboard");
  input.value=existing?.title||"";
  input.maxLength=48;
  const finish=async save=>{
    if(!spot.isConnected)return;
    const name=input.value.trim();
    editBoardId=null;
    colorBtn.disabled=true;
    spot.remove();
    closeMenu();
    renderBar();
    if(save && name) {
      const result=await mutate({op:"board",board:id,title:name,color});
      const next=id||result.board;
      if (pending.length)await pinItems(pending,next);
      if(!id) await switchBoard(next);
    }
    rail.focus({preventScroll:true});
  };
  input.onkeydown=e=>{
    e.stopPropagation();
    if(e.isComposing)return;
    if(["Escape","Enter"].includes(e.key)) {e.preventDefault();finish(e.key==="Enter");}
  };
  input.onblur=()=>setTimeout(()=>{if(!spot.contains(document.activeElement)&&menuOwner!=="color")finish(true);},70);
  spot.append(colorBtn,input);
  if(existing) [...boards.children].find(n=>n.dataset.id===id)?.replaceWith(spot);
  else boards.append(spot);
  input.focus();input.select();spot.scrollIntoView({block:"nearest",inline:"nearest"});
}
async function pinItems(ids,board,before="") {
  if(!ids.length)return;
  let keep=false;
  const b=boardOf(board);
  if(b?.locked) {
    if(!state.unlocked && !await verifyBoard(board,false))return;
    const how=await ask(tr("加入锁定的收藏板","Pin to a locked pinboard"),tr("移动后，这些内容只在锁定板中可见。选择复制会保留原记录。","Move to hide these items from history and search, or copy to keep the originals."),tr("移动","Move"),tr("复制","Copy"));
    if(!how)return;
    keep=how==="extra";
  }
  await mutate({op:"pin",ids,board,before,keep});
  if (b && b.id!==activeBoard)notice(tr("已固定到“"+b.title+"”","Pinned to "+b.title));
  rail.focus({preventScroll:true});
}
async function deleteBoard(b) {
  if (!await ask(tr("删除“"+b.title+"”？","Delete “"+b.title+"”?"),tr("仅存在于此收藏板的内容也会删除，无法撤销。","Items kept only on this pinboard will also be deleted. This cannot be undone."),tr("删除","Delete"),null,true))return;
  if(b.locked && !state.unlocked && !await verifyBoard(b.id,false))return;
  await mutate({op:"deleteBoard",board:b.id});
}
async function eraseHistory() {
  if(!await ask(tr("清空剪贴板历史？","Erase Clipboard History?"),tr("固定内容和收藏板会保留。此操作无法撤销，也不会清空 Windows 剪贴板。","Pinned items and pinboards will stay. This cannot be undone. The Windows clipboard will be unchanged."),tr("清空","Erase"),null,true))return;
  await mutate({op:"erase"});
}
async function deleteSelected(){
  const ids=selection.idsInOrder();
  if(!ids.length)return;
  if(ids.length>1 && !await ask(tr("删除 "+ids.length+" 条所选内容？","Delete "+ids.length+" selected items?"),tr("可以用 Ctrl + Z 撤销。","You can undo with Ctrl + Z."),tr("删除","Delete"),null,true))return;
  await mutate({op:"remove",ids,board:searching?"":activeBoard});
}
async function undoAction() {
  if(state.undo)await mutate({op:"undo"});
}
async function choose(paste,plain=false,asFile=false,ids=selection.idsInOrder()) {
  if (!ids.length || actionBusy)return;
  actionBusy=true;
  try {
    const result=await api("choose",{ids,paste,plain,asFile});
    if(result==="copied")notice(tr("已复制到剪贴板","Copied to clipboard"));
    if(result==="manual")notice(tr("已复制，回到目标应用按 Ctrl + V","Copied. Use Ctrl + V in the destination app."));
    if(result==="changed")notice(tr("剪贴板已改变，已取消粘贴","Clipboard changed. Paste cancelled."));
  } finally {actionBusy=false;}
}

function filters() {
  const options=[];
  for(const [value,label] of Object.entries(kindNames()))options.push({type:"type",value,label,svg:value});
  for(const [value,source] of Object.entries(state.apps))options.push({type:"app",value,label:source.label,app:source});
  for(const board of state.boards)if(!board.locked)options.push({type:"board",value:board.id,label:board.title,board});
  for(const [value,zh,en] of [
    ["today","今天","Today"],["yesterday","昨天","Yesterday"],["week","本周","This week"],["lastWeek","上周","Last week"],
    ["month","本月","This month"],["lastMonth","上个月","Last month"],["year","今年","This year"]
  ])options.push({type:"date",value,label:tr(zh,en),svg:"calendar",...Core.range(value)});
  for(const value of state.devices)options.push({type:"device",value,label:value,svg:"device"});
  return options;
}
function tagMark(t) {
  if (t.app)return sourceBadge(t.app,"tiny-icon");
  if (t.board)return dot(t.board);
  return icon(t.svg);
}
function renderTags() {
  const holder=$("#tags");
  holder.replaceChildren();
  for(const tag of tags) {
    const b=button("",()=>toggleFilter(tag),"tag");
    b.title=tr("移除 ","Remove ")+tag.label;
    b.append(tagMark(tag),tag.label);
    holder.append(b);
  }
  holder.scrollLeft=holder.scrollWidth;
  $("#reset-search").hidden=!query.value && !tags.length;
}
function sameTag(t,u){return t.type===u.type && t.value===u.value;}
function toggleFilter(t) {
  if(tags.some(e=>sameTag(e,t))) tags=tags.filter(e=>!sameTag(e,t));
  else tags.push(t);
  if (Core.norm(t.label).startsWith(Core.norm(query.value))) query.value="";
  renderTags();
  query.focus();
  list(true);
}
function filterEntry(t) {
  return row(t.label,null,()=>toggleFilter(t),"",{mark:tagMark(t),checked:tags.some(e=>sameTag(e,t))});
}
function allFilters() {
  if(menuOwner==="filters"){closeMenu();return;}
  if(!searching) startSearch();
  const all=filters();
  const entries=[
    ["type","类型","Type","apps"],["app","应用","App","device"],["board","收藏板","Pinboard","pin"],["date","日期","Date","calendar"],["device","设备","Device","device"]
  ].map(([key,zh,en,svg])=>{
    const group=all.filter(t=>t.type===key);
    return sub(tr(zh,en),svg,()=>[...group.map(filterEntry),key==="date"&&divider(),key==="date" && row(tr("自定义日期范围…","Custom date range…"),"calendar",customDate)],{disabled:!group.length});
  });
  menuBy($("#filters"),entries,"filters",true);
}
async function customDate() {
  const form=el("div","date-range");
  const a=el("input"),b=el("input");
  a.type=b.type="date"; a.required=b.required=true;
  form.append(a,el("span","","–"),b);
  const ok=await ask(tr("选择日期范围","Choose a date range"),form,tr("应用","Apply"));
  if(!ok||!a.value||!b.value)return;
  const start=new Date(a.value+"T00:00:00"), end=new Date(b.value+"T00:00:00");
  if(start>end){notice(tr("结束日期应晚于或等于开始日期","End date must not precede start date"));return;}
  end.setDate(end.getDate()+1);
  toggleFilter({type:"date",value:a.value+"/"+b.value,label:a.value+" – "+b.value,svg:"calendar",after:+start,before:+end});
}
function suggestions() {
  closeMenu();
  const term=Core.norm(query.value);
  if (!term)return;
  const found=filters().filter(t=>
    (Core.norm(t.label).startsWith(term) || ((t.type==="type"||t.type==="date") && Core.norm(t.value).startsWith(term))) &&
    !tags.some(existing=>sameTag(t,existing))
  ).slice(0,7);
  if(!found.length)return;
  const r=query.getBoundingClientRect();
  const m=menuAt(r.left-8,r.bottom+2,found.map(filterEntry),{owner:"suggest"});
  if(m && Core.norm(found[0].label)===term)setMenuHover(m,m.firstElementChild);
}
function startSearch(text="") {
  closeMenu();
  if (!searching) {
    searching=true; query.value=text;
    renderBar();
    list(true);
  }
  query.focus();
  if (text)suggestions();
}
async function endSearch() {
  closeMenu();
  resetQuery();
  renderBar();await list(true);rail.focus({preventScroll:true});
}
function focusResults() {
  closeMenu();rail.focus({preventScroll:true});reveal(selection.index);
}
function jumpToItem() {
  const item=currentItem();
  if(!item || selection.selected.size!==1)return;
  if(item.board && (searching || activeBoard!==item.board)) return showIn(item.board,item.id);
  if(item.history && (searching || activeBoard))return showIn("",item.id);
}
query.oninput=()=>{
  renderTags();
  list(true);
  if(!query.composing)suggestions();
};
query.oncompositionstart=()=>{query.composing=true;};
query.oncompositionend=()=>{query.composing=false;suggestions();};
query.addEventListener("keydown",e=>{
  if(e.key==="Backspace"&&!query.value&&tags.length && !e.isComposing){
    tags.pop();renderTags();list(true);e.preventDefault();
  }
});
$("#search-toggle").onclick=()=>startSearch();
$("#filters").onclick=allFilters;
$("#reset-search").onclick=()=>{
  query.value="";tags=[];renderTags();closeMenu();query.focus();list(true);
};
$("#more").onclick=showMore;
$("#add-board").onclick=()=>beginBoard();
boards.addEventListener("wheel",e=>{
  if(Math.abs(e.deltaY)>Math.abs(e.deltaX)){e.preventDefault();boards.scrollLeft+=e.deltaY;}
},{passive:false});
function dragDone() {
  drag=null;
  $(".drop-marker")?.remove();
  document.querySelectorAll(".drag,.dropzone,.shift-left,.shift-right").forEach(n=>n.classList.remove("drag","dropzone","shift-left","shift-right"));
}
function bindBoardDrag(b,board) {
  b.draggable=true;
  b.ondragstart=e=>{
    drag={board:board.id};b.classList.add("drag");
    e.dataTransfer.setData("application/x-rustpaste-board",board.id);
    e.dataTransfer.effectAllowed="move";
  };
  b.ondragend=dragDone;
  b.ondragover=e=>{
    if (!drag || drag.board===board.id)return;
    e.preventDefault();
    if (drag.ids) b.classList.add("dropzone");
    else {
      const r=b.getBoundingClientRect();
      const left=e.clientX<r.left+r.width/2;
      b.classList.toggle("shift-left",left);b.classList.toggle("shift-right",!left);
    }
    e.dataTransfer.dropEffect="move";
  };
  b.ondragleave=()=>b.classList.remove("dropzone","shift-left","shift-right");
  b.ondrop=e=>{
    e.preventDefault();
    if(!drag)return;
    const incoming=drag;
    const after=b.classList.contains("shift-right");
    dragDone();
    if(incoming.ids)pinItems(incoming.ids,board.id);
    else if(incoming.board!==board.id) {
      const ids=state.boards.map(b=>b.id).filter(id=>id!==incoming.board);
      ids.splice(ids.indexOf(board.id)+(after?1:0),0,incoming.board);
      mutate({op:"reorderBoards",ids});
    }
  };
}
$("#add-board").ondragover=e=>{
  if(drag?.ids){e.preventDefault();$("#add-board").classList.add("dropzone");}
};
$("#add-board").ondragleave=()=>$("#add-board").classList.remove("dropzone");
$("#add-board").ondrop=e=>{
  if(!drag?.ids)return;
  e.preventDefault();const {ids}=drag;dragDone();beginBoard(null,ids);
};
function bindCard(card,item,title) {
  card.onclick=e=>{
    if(e.defaultPrevented)return;
    const alreadyOnly=selection.current===item.id && selection.selected.size===1;
    const i=selection.ids.indexOf(item.id);
    if(i<0)return;
    const previousPreview=!pop.hidden && pop.dataset.view==="preview";
    focusResults();
    select(i,e.shiftKey,e.ctrlKey||e.metaKey,false);
    if(previousPreview)preview(item);
    if(e.target===title && alreadyOnly && !e.shiftKey&&!e.ctrlKey && e.detail===1) {
      const pending=setTimeout(()=>{if(!drag && selection.current===item.id && title.isConnected && pop.hidden) renameItem(item);},320);
      card.addEventListener("dblclick",()=>clearTimeout(pending),{once:true});
    }
  };
  card.ondblclick=e=>{
    if(e.ctrlKey || e.metaKey)return;
    e.preventDefault();
    select(selection.ids.indexOf(item.id),false,false,false);
    choose(true,pressed(e,prefs.plainKey));
  };
  card.oncontextmenu=e=>{
    e.preventDefault();closePop(false);
    rail.focus({preventScroll:true});
    if(!selection.selected.has(item.id))select(selection.ids.indexOf(item.id),false,false,false);
    cardMenu(e.clientX,e.clientY);
  };
  card.ondragstart=e=>{
    if(!selection.selected.has(item.id))select(selection.ids.indexOf(item.id),false,false,false);
    const ids=selection.idsInOrder();
    drag={ids};
    const exportText=ids.map(id=>cache.get(id)?.text||"").join("\r\n");
    e.dataTransfer.effectAllowed="copyMove";
    e.dataTransfer.setData("application/x-rustpaste",JSON.stringify(ids));
    if(!boardOf(item.board)?.locked && !ids.some(id=>cache.get(id)?.truncated || !cache.has(id))) {
      e.dataTransfer.setData("text/plain",exportText);
      if(ids.length===1&&item.kind==="link")e.dataTransfer.setData("text/uri-list",item.text);
    }
    for(const node of lane.children)node.classList.toggle("drag",selection.selected.has(node.dataset.id));
    if(native && ["image","file"].includes(item.kind)) {
      // A web drag cannot carry CF_HDROP to other applications.
      if(e.altKey) {e.preventDefault(); nativeDrag(ids); dragDone();}
    }
  };
  card.ondragend=dragDone;
}
rail.ondragover=e=>{
  if(!drag?.ids || !activeBoard || searching)return;
  e.preventDefault();
  const r=rail.getBoundingClientRect();
  if(e.clientX<r.left+52)rail.scrollLeft-=20;
  if(e.clientX>r.right-52)rail.scrollLeft+=20;
  let i=Core.clamp(Math.floor((e.clientX-r.left+rail.scrollLeft+metrics.side/2)/metrics.step),0,selection.ids.length);
  while(drag.ids.includes(selection.ids[i])) i++;
  drag.before=selection.ids[i]||"";
  const mark=$(".drop-marker",lane)||el("div","drop-marker");
  mark.style.left=metrics.gap/2+metrics.step*i-2+"px";
  lane.append(mark);
};
rail.ondragleave=e=>{if(!rail.contains(e.relatedTarget))$(".drop-marker")?.remove();};
rail.ondrop=e=>{
  if(!drag?.ids || !activeBoard || searching)return;
  e.preventDefault(); const {ids,before}=drag;dragDone();
  pinItems(ids,activeBoard,before);
};
rail.addEventListener("wheel",e=>{
  if(Math.abs(e.deltaY)<Math.abs(e.deltaX))return;
  e.preventDefault();
  const delta=e.deltaY*(e.deltaMode===1?24:e.deltaMode===2?rail.clientWidth:1);
  rail.classList.add("free");
  rail.scrollLeft+=Math.abs(delta)>=100?delta*2.35:delta;
  clearTimeout(rail.wheelTimer);
  rail.wheelTimer=setTimeout(()=>rail.classList.remove("free"),280);
},{passive:false});
const grip=$("#grip");
function setSide(size) {
  prefs.size=size;layout();reveal(selection.index,"instant");
}
grip.onpointerdown=e=>{
  if(e.button!==0)return;
  drag={y:e.screenY,h:metrics.side};
  grip.setPointerCapture(e.pointerId);
  deck.classList.add("resizing");
};
grip.onpointermove=e=>{
  if(!grip.hasPointerCapture(e.pointerId) || !drag)return;
  setSide(Math.round(Core.clamp(drag.h+(drag.y-e.screenY)*.82,100,520)));
};
grip.onlostpointercapture=()=>{
  drag=null;deck.classList.remove("resizing");savePrefs({size:metrics.side});
};
grip.ondblclick=()=>{setSide(0);savePrefs({size:0});};

function pressed(e,key) {
  return !!({Alt:e.altKey,Shift:e.shiftKey,Ctrl:e.ctrlKey})[key];
}
async function runCommand(command) {
  switch(command) {
    case "settings": return settings("general");
    case "new": return editItem();
    case "pause": return pause(state.recording?-1:0);
    case "stack": return createStack();
    case "locked": closePop(false);closeMenu(); await refresh();break;
    case "refresh": await refresh();break;
  }
}
function navKey(e) {
  const key=e.key;
  const i=selection.index;
  const next=({ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:selection.ids.length-1,ArrowUp:0,ArrowDown:selection.ids.length-1,PageUp:i-Math.max(1,Math.floor(rail.clientWidth/metrics.step)),PageDown:i+Math.max(1,Math.floor(rail.clientWidth/metrics.step))})[key];
  if(next===undefined || (!e.ctrlKey && (key==="ArrowUp"||key==="ArrowDown")))return false;
  select(next,e.shiftKey);
  if(!pop.hidden && pop.dataset.view==="preview") {
    if(currentItem())preview(currentItem());
    else renderLane().then(()=>{if(currentItem())preview(currentItem());});
  }
  return true;
}
function hotkey(e) {
  const {key,code,ctrlKey:ctrl,shiftKey:shift,altKey:alt}=e;
  if (e.isComposing || stackView || modal.open || editBoardId!==null) return false;
  if (menuKey(key))return true;
  if (key==="Escape") {
    if(!pop.hidden)closePop();
    else if(searching)endSearch();
    else dismiss();
    return true;
  }
  const typing=document.activeElement===query;
  if (!pop.hidden && pop.dataset.view!=="preview")return false;
  if (ctrl && code==="KeyF") {searching?allFilters():startSearch();return true;}
  if (key==="Tab" && searching) {
    if(typing)focusResults(); else query.focus();
    return true;
  }
  if (typing) {
    if (key==="Enter"||key==="ArrowDown"||(key==="ArrowRight"&&query.selectionStart===query.value.length)) {
      focusResults();return true;
    }
    return false;
  }
  if (key==="Control"||key==="Shift"||key==="Alt") {
    numbers=pressed(e,prefs.quick);updateSelection();return key==="Alt";
  }
  if (pressed(e,prefs.quick)&&/^(Digit|Numpad)[1-9]$/.test(code)) {
    const i=quickStart()+Number(code.at(-1))-1;
    if(selection.ids[i]&&!e.repeat) {
      select(i,false,false,false);
      choose(true,pressed(e,prefs.plainKey));
    }
    return true;
  }
  if(key==="Enter" && !e.target.closest("button")) {
    if(!e.repeat)choose(true,pressed(e,prefs.plainKey));
    return true;
  }
  const combination=Core.combo(e);
  if(combination===prefs.nextBoard || combination===prefs.prevBoard) {
    stepBoard(combination===prefs.nextBoard?1:-1);return true;
  }
  if(navKey(e))return true;
  if(e.repeat)return false;
  if(key==="ContextMenu" || (key==="F10"&&shift)) {
    const r=document.getElementById("c-"+selection.current)?.getBoundingClientRect();
    if(r)cardMenu(r.left+27,r.top+20);
    return true;
  }
  if (ctrl && !alt) {
    const actions={
      KeyA:()=>{selection.all();updateSelection();},
      KeyC:()=>choose(false),KeyD:()=>{if(selection.current){const b=state.boards[0];b?pinItems(selection.idsInOrder(),currentItem()?.board?"":b.id):beginBoard(null,selection.idsInOrder());}},
      KeyO:()=>openItem(currentItem()),KeyG:jumpToItem,
      KeyN:()=>shift?beginBoard():editItem(),KeyR:()=>renameItem(currentItem()),KeyE:()=>{if(currentItem())editItem(currentItem());},
      KeyT:()=>state.recording?menuBy($("#more"),pauseMenu(),"pause",true):pause(0),
      KeyL:()=>{if(shift)lockAll();},KeyZ:undoAction,Comma:()=>settings("general"),
      KeyQ:()=>{if(native)api("quit");}
    };
    if(actions[code]) {actions[code]();return true;}
  }
  if(!ctrl&&!alt && (key==="Delete"||key==="Backspace")){deleteSelected();return true;}
  if(key==="F2"){renameItem(currentItem());return true;}
  if(code==="Space"&&!e.target.closest("button")){
    if(!pop.hidden)closePop();
    else if(currentItem())preview(currentItem());
    return true;
  }
  if(!ctrl && !alt && !e.metaKey && pop.hidden) {
    if(key==="/") {startSearch();return true;}
    if(key==="Process" || e.keyCode===229) {startSearch();return false;}
    if(key.length===1) {
      if(searching) { query.focus(); return false; }
      startSearch(key);return true;
    }
  }
  return false;
}
document.addEventListener("keydown",e=>{
  if (hotkey(e)){e.preventDefault();e.stopPropagation();}
});
window.addEventListener("keyup",e=>{
  if(numbers&&!pressed(e,prefs.quick)){numbers=false;updateSelection();}
});
window.addEventListener("blur",()=>{if(numbers){numbers=false;updateSelection();}});
document.addEventListener("pointerdown",e=>{
  if(menus.contains(e.target) || modal.open || stackView)return;
  if(!e.target.closest("#more,#filters"))closeMenu();
  if(!pop.hidden&&!pop.contains(e.target)&&!e.target.closest(".card")) closePop();
  if(e.target===document.body)dismiss();
});
document.addEventListener("contextmenu",e=>{if(!e.target.closest('input,textarea,[contenteditable]'))e.preventDefault();});
