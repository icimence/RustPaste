"use strict";
// Parse in an inert template. Copy only text and a small set of formatting
// nodes into fresh elements. Never attach arbitrary clipboard markup or URLs.
function safeRich(html) {
  const t=el("template");
  t.innerHTML=String(html).slice(0,2000000);
  const allowed=new Set(["P","DIV","SPAN","STRONG","B","I","EM","S","STRIKE","U","DEL","H1","H2","H3","BR","OL","UL","LI","PRE","CODE","BLOCKQUOTE","SUB","SUP"]);
  const skip=new Set(["SCRIPT","STYLE","TEMPLATE","IMG","VIDEO","AUDIO","IFRAME","INPUT","BASE","LINK","OBJECT","FORM","TEXTAREA","NOEMBED","NOSCRIPT","META"]);
  let nodes=0;
  function clean(node,output,depth) {
    if (++nodes>40000 || depth>32)return;
    if(node.nodeType===Node.TEXT_NODE){output.append(node.nodeValue);return;}
    if(node.nodeType!==Node.ELEMENT_NODE || node.namespaceURI!=="http://www.w3.org/1999/xhtml" || skip.has(node.tagName))return;
    const name=allowed.has(node.tagName)?node.tagName.toLowerCase():"span";
    let box=el(name);
    const s=node.style;
    const style={fontWeight:"bold",fontStyle:"italic",textDecorationLine:"underline",verticalAlign:"super"};
    for (const prop of Object.keys(style)) {
      if (s?.[prop]===style[prop] || (prop==="fontWeight"&&Number(s?.fontWeight)>=600) || (prop==="textDecorationLine"&&s?.[prop]==="line-through")) {
        const wrap=el(prop==="fontWeight"?"b":prop==="fontStyle"?"i":prop==="verticalAlign"?"sup":s[prop]==="underline"?"u":"s");
        box.append(wrap);
        output.append(box);
        box=wrap;
      }
    }
    if(!box.parentNode)output.append(box);
    for(const child of node.childNodes) clean(child,box,depth+1);
  }
  const out=document.createDocumentFragment();
  for (const node of t.content.childNodes)clean(node,out,0);
  return out;
}
let dialogDone;
function installDialog(cls,contents,onClose) {
  closeMenu();closePop(false);
  if (dialogDone) {const finish=dialogDone; dialogDone=null;finish("");}
  modal.className="glass "+cls;
  modal.replaceChildren(...contents);
  if(!modal.open)modal.showModal();
  dialogDone=onClose;
  modal.onclose=()=>{
    if(modal.open)return;
    const done=dialogDone;
    dialogDone=null;
    done?.(modal.returnValue);
    modal.replaceChildren();
    syncFrame();
    if(!stackView) rail.focus({preventScroll:true});
  };
  modal.returnValue="";
  syncFrame();
}
function ask(title,content,ok,extra=null,danger=false) {
  return new Promise(resolve=>{
    const cancel=button(tr("取消","Cancel"),()=>modal.close(),"secondary");
    const accept=button(ok,()=>modal.close("ok"),danger?"primary danger":"primary");
    const controls=el("div","dialog-actions");
    controls.append(cancel);
    if(extra)controls.append(button(extra,()=>modal.close("extra"),"secondary"));
    controls.append(accept);
    installDialog("question",[el("h2","",title),typeof content==="string"?el("p","",content):content,controls],result=>resolve(result==="ok"||result==="extra"?result:null));
    (danger?cancel:accept).focus();
  });
}
function closePop(focus=true) {
  if(pop.hidden)return;
  releaseImage(pop);
  pop.replaceChildren();
  pop.hidden=true;
  pop.removeAttribute("data-view");
  if(focus)rail.focus({preventScroll:true});
  syncFrame();
}
function positionPop() {
  if(pop.hidden)return;
  const card=document.getElementById("c-"+pop.dataset.id);
  const rect=card?.getBoundingClientRect();
  const center=rect?rect.left+rect.width/2:innerWidth/2;
  const y=deck.offsetTop+metrics.toolbar;
  const top=Core.clamp(y-pop.offsetHeight-12,8,Math.max(8,innerHeight-pop.offsetHeight-8));
  const left=Core.clamp(center-pop.offsetWidth/2,9,Math.max(9,innerWidth-pop.offsetWidth-9));
  pop.style.left=left+"px"; pop.style.top=top+"px";
  pop.style.setProperty("--arrow",Core.clamp(center-left,30,pop.offsetWidth-30)+"px");
  pop.classList.toggle("overlap",top+pop.offsetHeight>=y);
  syncFrame();
}
function mountPop(view,id,...nodes) {
  closeMenu();
  releaseImage(pop);
  pop.className="glass";
  pop.dataset.view=view;
  pop.dataset.id=id||"";
  pop.replaceChildren(...nodes);
  pop.hidden=false;
  positionPop();
}
const detail = item => api("detail",{id:item.id});
async function renameItem(item) {
  if(!item)return;
  const input=el("input","name-input");
  input.value=item.title||"";input.maxLength=120;
  input.placeholder=kindNames()[item.kind];input.setAttribute("aria-label",tr("标题","Title"));
  const save=async()=>{
    const title=input.value.trim();
    await mutate({op:"rename",id:item.id,title});
    closePop();
  };
  const bar=el("div","rename-row");
  bar.append(input,button(tr("完成","Done"),save,"primary"));
  mountPop("rename",item.id,bar);
  input.onkeydown=e=>{if(!e.isComposing && e.key==="Enter"){e.preventDefault();save();}};
  input.focus();input.select();
}
let previewToken=0;
async function preview(item) {
  if(!item)return;
  const token=++previewToken;
  const record=await detail(item);
  if(token!==previewToken||!record)return;
  const bar=el("div","tool-row");
  const title=button(record.title || kindNames()[item.kind],()=>renameItem(record),"preview-title",item.kind);
  const right=el("div","buttons");
  if(item.kind==="image")right.append(
    iconBtn("rotate",tr("向右旋转","Rotate right"),()=>rotate(item)),
    iconBtn("scan",tr("提取文字","Recognize Text"),()=>recognize(item))
  );
  if(item.kind!=="file")right.append(iconBtn("edit",tr("编辑","Edit"),()=>editItem(record)));
  if(!boardOf(item.board)?.locked)right.append(iconBtn("share",tr("分享","Share"),e=>menuBy(e.currentTarget,shareMenu(item),"share",true)));
  right.append(iconBtn("pin",tr("固定","Pin"),e=>menuBy(e.currentTarget,pinMenu([item.id]),"pin",true)),iconBtn("close",tr("关闭","Close"),()=>closePop()));
  bar.append(title,right);
  const view=el("div","preview-content "+item.kind);
  const meta=el("div","meta");
  if(item.kind==="text") {
    const body=el("div","preview-text");
    if(record.html)body.append(safeRich(record.html));else body.textContent=record.text;
    view.append(body);
    meta.append(rangeText(record.count));
  } else if(item.kind==="color") {
    const swatch=el("div","swatch","#"+record.text.trim().replace(/^#/,"").toUpperCase());
    swatch.style.backgroundColor=swatch.textContent;swatch.style.color=Core.inkFor(swatch.textContent);
    view.append(swatch);meta.append(swatch.textContent);
  } else {
    view.append(visual(record,true));
    if(item.kind!=="image") {
      meta.append(button(tr("打开","Open"),()=>openItem(record),"secondary","open"));
      meta.prepend(el("span","path",record.text));
    } else meta.append(item.width+" × "+item.height);
  }
  const source=state.apps[item.app];
  if(source && item.kind!=="link"&&item.kind!=="file")meta.append(el("span","",source.label));
  mountPop("preview",item.id,bar,view,meta);
  rail.focus({preventScroll:true});
}
async function editItem(item) {
  if(item?.kind==="file")return preview(item);
  if(item?.kind==="image") return preview(item);
  const record=item?await detail(item):null;
  const id=record?.id||"";
  const bar=el("div","tool-row");
  const area=el("div","rich-editor");
  const formats=el("div","buttons format");
  const cancel=button(tr("取消","Cancel"),()=>closePop(),"secondary");
  const isColor=record?.kind==="color";
  let picker;
  const save=async()=>{
    let text,html="";
    if(isColor)text=picker.value.toUpperCase();
    else {
      text=area.innerText.replace(/\r\n/g,"\n");
      if(!text.trim()) {area.focus();notice(tr("请输入文本","Enter some text"));return;}
      if(area.querySelector("b,strong,em,i,u,s,strike,ol,ul,pre,h1,h2,h3,code,span[style]")) {
        const cleaned=el("div");
        cleaned.append(safeRich(area.innerHTML));
        html=cleaned.innerHTML;
      }
    }
    await mutate({op:"save",id,text,html,board:id?record.board:activeBoard});
    closePop();
  };
  if(isColor) {
    picker=el("input");picker.type="color";picker.value="#"+record.text.trim().replace(/^#/,"");
    const hex=el("input","name-input");hex.maxLength=7;
    hex.value=picker.value.toUpperCase();
    picker.oninput=()=>{hex.value=picker.value.toUpperCase();};
    hex.oninput=()=>{if(Core.kindOf(hex.value)==="color")picker.value="#"+hex.value.replace(/^#/,"");};
    area.classList.add("picker");
    area.append(picker,hex);
  } else {
    for (const [symbol,action] of [["B","bold"],["I","italic"],["U","underline"],["S","strikeThrough"]]) {
      const b=button(symbol,()=>{area.focus();document.execCommand(action);update();},"round "+action);
      b.onmousedown=e=>e.preventDefault();
      b.dataset.command=action;
      formats.append(b);
    }
    function update() {
      for(const b of formats.children)b.classList.toggle("on",document.queryCommandState(b.dataset.command));
    }
    area.contentEditable="true"; area.spellcheck=false;area.setAttribute("role","textbox");
    area.setAttribute("aria-label",tr("正文","Content"));
    if(record?.html)area.append(safeRich(record.html));else area.textContent=record?.text||"";
    area.onpaste=e=>{e.preventDefault();document.execCommand("insertText",false,e.clipboardData.getData("text/plain"));};
    area.ondrop=e=>e.preventDefault();
    area.oninput=area.onkeyup=area.onmouseup=update;
    area.onkeydown=e=>{if(e.ctrlKey && (e.key==="Enter"||e.code==="KeyS")){e.preventDefault();save();}};
  }
  bar.append(cancel,formats,button(tr("保存","Save"),save,"primary"));
  mountPop("edit",id,bar,area);
  if(!isColor)area.focus();
}
async function rotate(item) {
  await mutate({op:"rotate",id:item.id});
  await preview(cache.get(item.id) || item);
}
async function recognize(item) {
  const text=await api("recognize",{id:item.id});
  if(!text){notice(tr("未识别到文字","No text recognized"));return;}
  const box=el("div","preview-text",text);
  const bar=el("div","tool-row");
  bar.append(button(tr("返回","Back"),()=>preview(item),"secondary"),el("strong","",tr("图像文字","Text in Image")),button(tr("保存为文本","Save as Text"),async()=>{
    await mutate({op:"save",text,html:"",board:activeBoard,id:""});closePop();
  },"primary"));
  mountPop("preview",item.id,bar,box);
}
async function openItem(item) {
  if (!item||!["file","link"].includes(item.kind))return;
  const info=await detail(item);
  if (await ask(tr("使用默认应用打开？","Open in the default application?"),info.text,tr("打开","Open"))) {
    await api("open_item",{id:item.id});
  }
}
function shareMenu(item) {
  return [
    row(tr("复制","Copy"),"copy",()=>choose(false,false,false,[item.id]),"Ctrl C"),
    row(tr("存储到文件…","Save to File…"),"save",()=>saveItem(item)),
    (item.kind==="file"||item.kind==="image")&&row(tr("拖到其他应用","Drag to Another App"),"file",()=>notice(tr("按住 Alt 拖动卡片，可作为文件拖出。","Hold Alt and drag the card to export as a file.")))
  ];
}
async function saveItem(item) {
  if(await api("save_item",{id:item.id}))notice(tr("已保存","Saved"));
}
async function nativeDrag(ids) {
  try { await api("drag_files",{ids}); } catch(e) {report(e);}
}
