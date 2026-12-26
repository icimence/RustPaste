(async function verifyNative(){
  const checks=[];
  const verify=(flag,label)=>{if(!flag)throw new Error(label);checks.push(label);};
  try{
    verify(!state.needsSetup && !state.recording && state.total===47,"live snapshot");
    verify(selection.ids.length===47 && currentItem().kind==="image","initial render");
    verify(document.querySelectorAll(".card").length<30,"virtualization");
    verify(document.querySelector(".card-title").offsetHeight>0,"visible CSS");
    verify(document.querySelector("article").style.getPropertyValue("--head")==="#0088ff","dynamic properties");
    const imageId=selection.current;
    const bytes=await api("picture",{id:imageId,full:true});
    verify(bytes.byteLength>12 && new Uint8Array(bytes)[0]===137,"PNG IPC");
    await mutate({op:"rotate",id:imageId});
    verify(currentItem().height===120&&currentItem().width===60,"rotate");
    const extra=await api("cards",{ids:selection.ids.slice(24,30)});
    verify(extra.length===6,"paging");
    const board=state.boards[0].id;
    await mutate({op:"pin",ids:[imageId],board,before:"",keep:false});
    await switchBoard(board);
    verify(selection.ids.length===1&&currentItem().id===imageId,"pin");
    await mutate({op:"save",id:"",board,text:"RustPaste 你好",html:"<b>RustPaste</b> 你好"});
    const saved=selection.current;
    verify(currentItem().text==="RustPaste 你好","save");
    verify((await api("detail",{id:saved})).html==="<b>RustPaste</b> 你好","formatted edit");
    await mutate({op:"rename",id:saved,title:"筛选标签"});
    const q={search:true,text:"筛选",tags:[{type:"board",value:board}]};
    const results=await api("browse",{q});
    verify(results.ids[0]===saved&&results.ids.length===1,"filtered search");
    await mutate({op:"remove",ids:[saved],board});
    verify(selection.ids.length===1,"delete");
    await undoAction();
    verify(selection.ids.length===2,"undo");
    const rect=deck.getBoundingClientRect();
    await api("frame",{rects:[{x:deck.offsetLeft,y:deck.offsetTop,width:rect.width,height:rect.height,radius:25}]});
    await api("finish",{ok:true,report:checks.length+" passed, "+innerWidth+" x "+innerHeight});
  }catch(e){
    await window.__TAURI__.core.invoke("finish",{ok:false,report:"after "+checks.length+" checks: "+String(e)});
  }
})();
