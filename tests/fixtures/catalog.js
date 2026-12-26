"use strict";
// Session-only example content. This adapter has no system clipboard access.
function exampleLibrary(en) {
  const tr = (zh, english) => en ? english : zh;
  const apps = {};
  for (const [key,label,color] of [
    ["maps","Maps","#34c759"],["browser","Browser","#0088ff"],["notes","Notes","#f8b900"],
    ["photos","Photos","#ff383c"],["books","Books","#ff8d1a"],["message","Messages","#34c759"],
    ["editor","Code","#0088ff"],["mail","Mail","#0088ff"],["folder","Explorer","#0088ff"],
    ["slides","Keynote","#0088ff"],["rustpaste","RustPaste","#5856d6"]
  ]) apps[key] = {label,color,icon:key};
  const boards = [
    {id:"links",title:tr("常用链接","Useful Links"),color:Core.colors[0]},
    {id:"notes",title:tr("重要笔记","Important Notes"),color:Core.colors[2]},
    {id:"email",title:tr("邮件模板","Email Templates"),color:Core.colors[3]},
    {id:"code",title:tr("代码片段","Code Snippets"),color:Core.colors[4]},
  ];
  const device = tr("这台电脑","This PC");
  let serial = 0;
  const now = Date.now();
  function make(app, minutes, text, options={}) {
    const id = "sample-"+(++serial);
    const item={id,time:now-minutes*60000,app,text,kind:Core.kindOf(text),title:"",caption:"",device,board:"",history:true,...options};
    item.count = Array.from(text).length;
    return item;
  }
  const memo=tr("每一次复制，都可以随时找回。\n\n文字、链接、照片和文件会出现在同一条时间线上。在面板里直接输入关键词，或者把想要留住的灵感拖进收藏板。","Every idea starts somewhere. Keep the text, links, pictures and files you copy within reach, wherever you work.\n\nStart typing to find something again or drag it to a pinboard to keep it for later.");
  let items=[
    make("maps",0,"https://maps.apple.com/?q=Harbor+Cafe",{caption:tr("海湾咖啡馆","Harbor Café"),art:"map",board:"links"}),
    make("browser",3,"https://atelier.example/collection",{caption:tr("春日家具系列","The Spring Collection"),art:"sofa",board:"links"}),
    make("notes",7,memo,{board:"notes"}),
    make("photos",420,tr("夏日花园","Summer garden"),{kind:"image",art:"summer",width:1440,height:1700}),
    make("books",540,"https://books.apple.com/book/alice",{caption:tr("爱丽丝漫游奇境","Alice’s Adventures in Wonderland"),art:"book",board:"links"}),
    make("browser",720,"https://horizon.example/portfolio",{caption:tr("山间的最后一束光","The Last Light"),art:"hills"}),
    make("editor",1440,'fn main() {\n    let message = "Hello, World!";\n    println!("{message}");\n}',{board:"code",art:"syntax"}),
    make("photos",2760,"Iris",{kind:"image",art:"iris",width:1180,height:1260}),
    make("folder",4200,"Documents / Studio / portfolio.zip",{kind:"file",files:["Documents/Studio/portfolio.zip"]}),
    make("slides",5200,tr("小城旅行计划\n周五傍晚的市集，海边的晚餐，周六去看展。记得带上相机，留一点时间漫步。","A seaside weekend\nAn early market, dinner by the water, a Saturday exhibition. Bring a camera and leave time to wander."),{board:"notes",art:"serif"}),
    make("mail",6600,"https://gallery.example/exhibitions",{caption:tr("春季展览","Spring hours"),art:"iris",board:"links"}),
    make("editor",9700,"#FC612B"),
    make("mail",11000,"https://studio.example/rooms",{caption:tr("设计工作室","Studio & Spaces"),art:"sofa"}),
    make("message",15900,tr("周一上午十点半，和团队讨论海报设计。","Weekly design check-in, Mondays at 10:30."),{board:"notes"}),
    make("notes",18000,tr("周一至周五 09:00 – 17:30\n周六、日休息","Mon – Fri 09:00 – 17:30\nClosed on weekends"),{history:false,board:"email",title:tr("工作时间","Opening Hours")}),
    make("notes",18400,tr("您好，\n\n感谢您的来信。我们已收到您的申请，将在两个工作日内回复。","Hello,\n\nThank you for your message. We'll get back to you within two business days."),{history:false,board:"email",title:tr("确认收件","Confirmation")}),
    make("notes",18700,tr("林一\n产品设计师\n三月设计工作室","Ada Miller\nProduct designer\nMarch Design Studio"),{history:false,board:"email",title:tr("签名","Signature")}),
    make("editor",20000,"const ready = await init();\nif (ready) {\n  render(views);\n}",{art:"syntax",history:false,board:"code",title:"Render"}),
    make("editor",30000,".card {\n  display: grid;\n  aspect-ratio: 1;\n  overflow: hidden;\n}",{art:"syntax",history:false,board:"code",title:"CSS Grid"}),
    make("browser",34000,"https://www.rust-lang.org/",{caption:"Rust",history:false,board:"links"})
  ];
  const byId = id => items.find(item=>item.id===id);
  let order=items.map(i=>i.id);
  const undo=[];
  const stack = {items:[],active:false,reverse:false,plain:false,undo:false};
  function op(a) {
    const ids = a.ids || [];
    const selected = ids.map(byId).filter(Boolean);
    const row = byId(a.id);
    const board = boards.find(b=>b.id===a.board);
    let focus = "";
    if (a.op==="undo") {
      const previous = undo.pop();
      if (previous) {
        items = previous.items;
        boards.splice(0,boards.length,...previous.boards);
        order = previous.order;
      }
      return {focus};
    }
    if (a.op==="stack") {
      stack.items.unshift(...selected.map(it=>structuredClone(it)));
      stack.active=true;
      return {focus};
    }
    if (a.op==="erase" || a.op==="deleteBoard") undo.length=0;
    else {
      undo.push(structuredClone({items,boards,order}));
      if (undo.length>20) undo.shift();
    }
    switch(a.op) {
      case "board":
        if (board) Object.assign(board,{title:a.title,color:a.color});
        else {
          const id="pin-"+(++serial);
          boards.push({id,title:a.title,color:a.color});
          return {board:id};
        }
        break;
      case "deleteBoard":
        if (!board) break;
        boards.splice(boards.indexOf(board),1);
        for (const it of items) if (it.board===board.id) it.board="";
        break;
      case "reorderBoards":
        boards.sort((x,y)=>ids.indexOf(x.id)-ids.indexOf(y.id));
        break;
      case "pin":
        for (const it of selected) it.board = a.board || "";
        if (a.board) order=Core.reordered(order,ids,a.before);
        break;
      case "rename":
        if (row) row.title=a.title;
        break;
      case "save": {
        const it = row || make("rustpaste",0,a.text,{history:!a.board,board:a.board||""});
        const same = it.text===a.text;
        Object.assign(it,{text:a.text,html:a.html||"",kind:Core.kindOf(a.text),count:Array.from(a.text).length});
        if (!same) {delete it.art; it.caption="";}
        if (!row) {items.unshift(it);order.unshift(it.id);}
        focus=it.id;
        break;
      }
      case "rotate":
        if(row){row.rotation=((row.rotation||0)+90)%360;[row.width,row.height]=[row.height,row.width];}
        break;
      case "erase":
        items.forEach(it=>{it.history=false});
        break;
      case "remove":
        for (const it of selected) {
          if (a.board || !it.history) it.board="";
          else it.history=false;
        }
        break;
      default:
        undo.pop();
        throw new Error(tr("请先在桌面版开启记录","Start recording in the desktop app first"));
    }
    items=items.filter(it=>it.history||it.board);
    return {focus};
  }
  return {
    stack,
    info:()=>({boards,apps,devices:[device],undo:undo.length>0,total:items.filter(i=>i.history).length}),
    query:q=>{
      const found=items.filter(i=>Core.matches(i,q,apps,boards));
      if (q.board && !q.search) found.sort((a,b)=>order.indexOf(a.id)-order.indexOf(b.id));
      return {ids:found.map(i=>i.id),items:found};
    },
    get:byId,
    op
  };
}
