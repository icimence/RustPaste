"use strict";
// Executed only by tests/run-ui.ps1 in an isolated, static Edge profile.
window.addEventListener("load",async()=>{
  const page=new URLSearchParams(location.search).get("scene")||"test";
  const steps=[];
  const errors=[];
  window.addEventListener("error",e=>errors.push(e.message));
  window.addEventListener("unhandledrejection",e=>errors.push(String(e.reason)));
  const tick=()=>new Promise(r=>setTimeout(r,8));
  function key(code,options={}) {
    const plain={Space:" ",KeyF:"f",KeyZ:"z",KeyA:"a",KeyE:"e",KeyN:"n",KeyR:"r",KeyG:"g",Digit1:"1"};
    const target=document.activeElement||document.body;
    target.dispatchEvent(new KeyboardEvent("keydown",{code,key:plain[code]||code,cancelable:true,bubbles:true,...options}));
  }
  function assert(flag,name) {
    if(!flag)throw new Error(name);
    steps.push(name);document.title="STEP "+steps.length;
  }
  const act=()=>$(".card[aria-selected='true']");
  const visible=el=>el && el.offsetWidth>0 && el.offsetHeight>0;
  function searchValue(value) {
    query.value=value;
    query.dispatchEvent(new Event("input",{bubbles:true}));
  }
  try {
    await tick();
    if(page==="onboarding"||page==="paused") {
      assert(modal.open && modal.classList.contains("welcome") && deck.hidden,"first-run tutorial only");
      assert(lane.childElementCount===0 && state.total===0 && !state.recording,"no history before choice");
      await $(page==="paused"?".welcome .secondary":".welcome .primary").onclick();
      await tick();
      assert(!modal.open && !state.needsSetup && state.recording===(page==="onboarding"),"saved choice");
      await openDeck();
      assert(!modal.open && visible(deck) && selection.ids.length===0 && state.boards.length===0,"no repeated onboarding or seed data");
      document.title="PASS "+steps.length;
      return;
    }
    if(page!=="test") {
      switch(page){
        case "search":startSearch();toggleFilter(filters().find(t=>t.type==="type"&&t.value==="link"));searchValue("L");break;
        case "editor":select(2);await editItem(cache.get("sample-3"));break;
        case "preview":await preview(cache.get("sample-4"));break;
        case "menu":select(2);cardMenu(380,innerHeight-255);break;
        case "privacy":settings("privacy");break;
        case "general":settings("general");break;
        case "keys":settings("keys");break;
        case "board":await switchBoard("email");break;
        case "stack":select(3,true);await createStack();break;
        case "numbers":key("Control",{ctrlKey:true});break;
        case "lock":state.boards[0].locked=true;await switchBoard(state.boards[0].id);break;
        case "compact":setSide(155);break;
      }
      const menu=$(".menu");
      document.title="SCENE "+page+" "+JSON.stringify([innerHeight,innerWidth,scrollY,document.body.scrollTop,menu?.style.top,menu?.offsetHeight,menu?.getBoundingClientRect().top,query.getBoundingClientRect().bottom,deck.offsetTop]);
      return;
    }
    assert(visible(deck),"loaded");
    assert(!!act() && selection.index===0,"initial selection");
    assert(deck.offsetHeight===metrics.height,"computed height");
    assert($("#bar").scrollWidth<=deck.clientWidth+1,"toolbar fits");
    assert(rail.scrollWidth>innerWidth,"scrollable history");
    key("ArrowRight");
    assert(selection.index===1,"next item");
    key("ArrowRight",{shiftKey:true});
    assert(selection.selected.size===2,"range selection");
    key("Control",{ctrlKey:true});
    assert($(".number",act()).textContent==="2","quick number");
    document.dispatchEvent(new KeyboardEvent("keyup",{key:"Control",bubbles:true}));
    key("KeyA",{ctrlKey:true});assert(selection.selected.size===selection.ids.length,"select all");
    key("Home");assert(selection.index===0&&selection.selected.size===1,"home");
    key("End");assert(selection.index===selection.ids.length-1,"end");
    key("Home");
    key("Space");await tick();assert(visible(pop)&&pop.dataset.view==="preview","quick look");
    key("Escape");assert(pop.hidden,"escape preview");
    key("KeyF",{ctrlKey:true});assert(query===document.activeElement,"search focus");
    key("KeyF",{ctrlKey:true});assert(visible($(".menu")),"filter list");
    key("Escape");assert(!menuOpen(),"dismiss filters");
    searchValue("gallery.example");await tick();
    assert(selection.ids.length===1&&currentItem()?.app==="mail","keyword result");
    key("Enter");assert(document.activeElement===rail&&searching,"return focuses result");
    key("KeyG",{ctrlKey:true});await tick();
    assert(activeBoard==="links"&&!searching&&selection.current==="sample-11","jump to pinboard");
    await switchBoard("");
    startSearch();toggleFilter(filters().find(t=>t.type==="type"&&t.value==="image"));await tick();
    assert(selection.ids.length===2&&tags.length===1,"image filter");
    toggleFilter(filters().find(t=>t.type==="app" && t.value==="mail"));await tick();
    assert(!selection.ids.length&&visible($("#empty")),"empty intersection");
    key("Backspace");await tick();assert(selection.ids.length===2,"remove last tag");
    key("Escape");await tick();assert(!searching&&selection.ids.length>2,"exit search");
    const before=state.boards.length;
    key("KeyN",{ctrlKey:true,shiftKey:true});await tick();
    const bi=$(".board-edit input");
    assert(visible(bi)&&document.activeElement===bi,"new board field");
    bi.value="Photos";key("Enter");await tick();
    assert(state.boards.length===before+1&&boardOf(activeBoard).title==="Photos","add board");
    const boardId=activeBoard;
    await pinItems(["sample-4","sample-8"],boardId);
    assert(selection.ids.length===2,"batch pin");
    await pinItems(["sample-8"],boardId,"sample-4");
    assert(selection.ids[0]==="sample-8","reorder");
    select(0);key("Delete");await tick();assert(selection.ids.length===1,"remove from board");
    key("KeyZ",{ctrlKey:true});await tick();assert(selection.ids.length===2,"undo");
    key("KeyN",{ctrlKey:true});await tick();
    assert(visible($(".rich-editor")),"new text");
    $(".rich-editor").innerText="An original note";
    $(".tool-row .primary").click();await tick();
    assert(currentItem()?.text==="An original note","save text in board");
    key("KeyR",{ctrlKey:true});await tick();assert(visible($(".name-input")),"rename");
    $(".name-input").value="QA title";$(".rename-row .primary").click();await tick();
    assert(currentItem()?.title==="QA title","custom title");
    key("KeyE",{ctrlKey:true});await tick();assert($(".rich-editor").innerText==="An original note","edit");
    $(".rich-editor").innerText="Revised note";$(".tool-row .primary").click();await tick();
    assert(currentItem()?.text==="Revised note","in-place update");
    const check=el("div");check.append(safeRich('<b>OK</b><script>throw 1</script><img src="x" onerror="alert(1)"><svg onload="alert(1)"></svg>'));
    assert(check.innerHTML==="<b>OK</b>","inert untrusted HTML");
    await switchBoard("");select(2,true);
    await createStack();
    assert(visible(stackRoot)&&stackState.items.length===3,"stack");
    const first=stackState.items[0].id;
    await stackCommand("reverse");assert(stackState.items.at(-1).id===first,"reverse");
    await stackCommand("remove",{key:stackState.items[0].key});assert(stackState.items.length===2,"remove one");
    await stackCommand("undo");assert(stackState.items.length===3,"undo stack operation");
    await stackCommand("close");assert(stackRoot.hidden,"close stack");
    cardMenu(innerWidth-5,innerHeight-5);
    assert($(".menu").getBoundingClientRect().right<=innerWidth && $(".menu").getBoundingClientRect().bottom<=innerHeight,"onscreen context menu");
    closeMenu();
    setSide(148);await renderLane();assert(act().classList.contains("compact"),"compact");
    setSide(0);await renderLane();assert(!act().classList.contains("compact"),"default size");
    for(const tab of ["general","privacy","keys","sync","about"]) {
      settings(tab);
      assert(visible(modal)&&$(".settings-body").scrollWidth<=$(".settings-body").clientWidth+1,"settings "+tab);
      modal.close();
    }
    await tick();
    assert(errors.length===0,"no exceptions "+errors.join(" "));
    document.title="PASS "+steps.length;
  }catch(e){document.title="FAIL "+steps.length+" "+String(e).slice(0,250)+" "+errors.join(" ").slice(0,200);}
});
