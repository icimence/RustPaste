"use strict";
const stackRoot=$("#stack");
let stackState={active:false,items:[],undo:false,plain:false,reverse:false,hotkey:false};
let stackDrag=null,stackRequest=0;
async function createStack() {
  if (lockedHere())return;
  const ids=selection.idsInOrder();
  await stackCommand("add",{ids});
}
async function initStack() {
  await desktop.event.listen("stack-changed",refreshStack);
  await desktop.event.listen("alert",e=>notice(e.payload));
  await refreshStack();
}
async function refreshStack() {
  const request=++stackRequest;
  const view=await api("stack_snapshot");
  if(request!==stackRequest)return;
  stackState=view;
  await manifest();
  if(native && stackView)root.classList.toggle("acrylic",state.acrylic);
  layout();renderStack();
}
async function stackCommand(op,params={}) {
  await api("stack_action",{action:{op,...params}});
}
function stackMenu(e){
  menuBy(e.currentTarget,[
    row(tr("全部粘贴","Paste All"),"paste",()=>stackCommand("all"),"",{disabled:!stackState.items.length}),
    row(tr("反转顺序","Reverse Order"),"reverse",()=>stackCommand("reverse"),"",{checked:stackState.reverse}),
    row(tr("粘贴为纯文本","Paste as Plain Text"),"plain",()=>stackCommand("plain"),"",{checked:stackState.plain})
  ],"stack",true);
}
function stackRow(item) {
  const b=el("article","stack-item");b.draggable=true;b.dataset.key=item.key;
  const label=item.text.trim().replace(/^https?:\/\//i,"") || item.title || kindNames()[item.kind];
  if(item.kind==="image" || item.hasImage) {
    if(item.kind!=="image")b.append(el("span","stack-label",label));
    b.append(visual(item));
  }else{
    b.append(el("span","stack-label",label));
    if(item.kind==="link"||item.kind==="file")b.append(icon(item.kind));
    if(item.kind==="color") {
      const swatch=el("span","stack-color");
      swatch.style.backgroundColor="#"+item.text.trim().replace(/^#/,"");
      b.append(swatch);
    }
  }
  b.title=label;
  const remove=iconBtn("close",tr("移除","Remove"),e=>{e.stopPropagation();stackCommand("remove",{key:item.key});});
  remove.classList.add("stack-remove");b.append(remove);
  b.ondblclick=e=>{if(!e.target.closest("button"))stackCommand("paste",{key:item.key});};
  b.oncontextmenu=e=>{
    e.preventDefault();
    menuAt(e.clientX,e.clientY,[
      row(tr("粘贴","Paste"),"paste",()=>stackCommand("paste",{key:item.key})),
      row(tr("删除","Delete"),"trash",()=>stackCommand("remove",{key:item.key}))
    ],{owner:"stack"});
  };
  b.ondragstart=e=>{
    stackDrag={key:item.key};
    e.dataTransfer.setData("application/x-stack-row",item.key);
    if(!item.truncated && item.kind!=="image")e.dataTransfer.setData("text/plain",item.text);
    e.dataTransfer.effectAllowed="copyMove";
    b.classList.add("drag");
  };
  b.ondragend=e=>{
    b.classList.remove("drag");
    if(stackDrag && (e.dataTransfer.dropEffect==="copy" || e.dataTransfer.dropEffect==="move"))stackCommand("remove",{key:item.key});
    stackDrag=null;
  };
  b.ondragover=e=>{
    if(!stackDrag)return;
    e.preventDefault();
    const r=b.getBoundingClientRect();
    const up=e.clientY<r.top+r.height/2;
    b.classList.toggle("top",up);b.classList.toggle("bottom",!up);
    stackDrag.before=up?item.key:b.nextElementSibling?.dataset.key||"";
  };
  b.ondragleave=()=>b.classList.remove("top","bottom");
  return b;
}
function renderStack() {
  releaseImage(stackRoot);
  stackRoot.replaceChildren();stackRoot.hidden=!stackState.active;
  if(stackRoot.hidden)return;
  const head=el("div","stack-top");
  const label=el("strong","",tr("粘贴栈","Stack"));
  const undo=iconBtn("undo",tr("撤销","Undo"),()=>stackCommand("undo"));
  undo.disabled=!stackState.undo;
  head.append(sourceBadge({icon:"rustpaste",label:"RustPaste"},"tiny-icon"),label,undo,
    iconBtn("more",tr("更多","More"),stackMenu),iconBtn("close",tr("关闭并清空","Close and clear"),()=>stackCommand("close")));
  head.onpointerdown=e=>{
    if(e.target.closest("button")||e.button!==0)return;
    if(native && stackView)api("move_stack");
    else {
      const r=stackRoot.getBoundingClientRect();const dx=e.clientX-r.left,dy=e.clientY-r.top;
      head.setPointerCapture(e.pointerId);
      head.onpointermove=event=>{
        if(!head.hasPointerCapture(event.pointerId))return;
        stackRoot.style.left=Core.clamp(event.clientX-dx,4,innerWidth-r.width-4)+"px";
        stackRoot.style.top=Core.clamp(event.clientY-dy,4,innerHeight-r.height-4)+"px";
        syncFrame();
      };
    }
  };
  const list=el("div","stack-list");
  if(stackState.items.length)list.append(...stackState.items.map(stackRow));
  else list.append(el("p","",tr("复制内容以添加到粘贴栈。","Copy something to add it to the stack.")));
  stackRoot.append(head,list);
  if(native && !stackState.hotkey && stackState.items.length && prefs.direct) {
    label.title=tr("Ctrl + V 不可用，双击粘贴","Ctrl + V unavailable. Double-click an item.");
    label.append(" · ",tr("双击粘贴","Double-click"));
  }
  stackRoot.ondragover=e=>{if(stackDrag || e.dataTransfer.types.includes("text/plain"))e.preventDefault();};
  stackRoot.ondrop=e=>{
    e.preventDefault();
    if(stackDrag){
      const {key,before}=stackDrag;
      stackDrag=null;
      stackCommand("move",{key,before:before||""});
    } else {
      const text=e.dataTransfer.getData("text/plain");
      if(text.trim())stackCommand("add",{text});
    }
  };
}
