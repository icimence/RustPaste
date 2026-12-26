(async function firstRun(){
  const checks=[];
  function expect(ok,label){if(!ok)throw Error(label);checks.push(label);}
  try {
    expect(modal.open && modal.classList.contains("welcome"),"first launch");
    expect(deck.hidden && !document.querySelector(".card"),"no preset items");
    expect(!state.recording && !state.total && !state.boards.length,"fresh data");
    const keep=modal.querySelector("select");
    keep.value="7";
    await modal.querySelector("button.primary").onclick();
    expect(!modal.open && !state.needsSetup && state.recording,"setup complete");
    expect(!deck.hidden && !selection.ids.length && !boards.querySelector("[data-id]:not([data-id=''])"),"empty timeline");
    await api("restart");
    await openDeck();
    expect(!modal.open && !state.needsSetup,"tutorial appears only once");
    expect(!selection.ids.length && !document.querySelector(".card"),"still empty");
    expect(state.recording && prefs.keep===7,"retention and activation persisted");
    await api("frame",{rects:[{x:deck.offsetLeft,y:deck.offsetTop,width:deck.offsetWidth,height:deck.offsetHeight,radius:25}]});
    await api("finish",{ok:true,report:"first launch: "+checks.length+" checks passed"});
  }catch(e){await api("finish",{ok:false,report:"at "+checks.length+": "+String(e)});}
})();
