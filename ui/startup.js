"use strict";
async function openDeck() {
  if(stackView) return;
  if (!await manifest())return;
  root.classList.toggle("acrylic",state.acrylic);
  if(state.needsSetup) {
    deck.hidden=true;
    layout();
    if(!modal.open || !modal.classList.contains("welcome"))welcome();
    syncFrame();
    return;
  }
  closeMenu();
  closePop(false);
  if(modal.open) modal.close("cancel");
  $("#notice").hidden=true;
  deck.hidden=false;
  deck.classList.remove("depart");
  numbers=false;
  drag=null;
  activeBoard="";
  resetQuery();
  renderBar();
  await list(true);
  rail.focus({preventScroll:true});
  deck.classList.remove("arrive");
  void deck.offsetWidth;
  deck.classList.add("arrive");
  if(state.error)notice(state.error);
}
async function dismiss() {
  if (stackView) return;
  closeMenu();
  closePop(false);
  deck.classList.remove("arrive");
  deck.classList.add("depart");
  await Promise.allSettled(deck.getAnimations().map(a=>a.finished));
  if(deck.classList.contains("depart")) await api("hide");
}
async function init() {
  if(!native)return;
  root.classList.toggle("native",native);
  root.classList.toggle("stack-view",stackView);
  theme.addEventListener("change",layout);
  if(stackView) { await initStack(); return; }
  const resize=new ResizeObserver(syncFrame);
  for(const node of [pop,deck,modal,stackRoot]) resize.observe(node);
  window.addEventListener("resize",()=>{
    layout();
    if (!pop.hidden)positionPop();
    if (menuOwner==="suggest")suggestions();
    else if(menuOwner==="filters"){closeMenu();allFilters();}
    else if(menuOpen())closeMenu();
  });
  rail.addEventListener("scroll",scheduleRender,{passive:true});
  if(native) {
    const listen=desktop.event.listen;
    await listen("opened",openDeck);
    await listen("changed",async()=>{
      if (!document.hidden && !deck.hidden) await refresh();
    });
    await listen("closed",()=>{
      closeMenu();closePop(false);
      if(modal.open)modal.close("cancel");
      numbers=false;
      clearCards();
      resetQuery();
    });
    await listen("action",({payload})=>{if(!state.needsSetup)runCommand(payload);});
    await listen("alert",({payload})=>notice(payload));
  }
  await openDeck();
  if(native) {
    await api("ready");
    await renderLane();
    syncFrame();
  }
}
init().catch(error=>{report(error); if(native)api("startup_error").catch(()=>{});});
