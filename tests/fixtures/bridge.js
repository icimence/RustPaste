"use strict";
// This adapter lives outside frontendDist and is included by run-ui.ps1 only.
// It drives the same IPC contract as WebView2 without contacting the desktop.
(() => {
  const params=new URLSearchParams(location.search);
  const first=["welcome","onboarding","paused"].includes(params.get("scene"));
  const empty=first||params.get("scene")==="empty";
  const lib=exampleLibrary(params.get("lang")==="en");
  const handlers=new Map();
  const current={needsSetup:first,prefs:{lang:params.get("lang")||"zh",theme:params.get("theme")||"light"},
    acrylic:true,shortcut:true,listener:true,stackShortcut:true,recording:!first&&params.get("scene")!=="paused",target:"Notepad"};
  const stack={active:false,items:[],plain:false,reverse:false};
  let undo=[];
  function queue(a){
    if(["move","remove","reverse"].includes(a.op))undo.push(structuredClone(stack.items));
    if(a.op==="add"){
      stack.items.unshift(...a.ids.map((id,i)=>({...lib.get(id),key:i+"-"+id})));
      stack.active=true;
    }
    if(a.op==="remove")stack.items=stack.items.filter(i=>i.key!==a.key);
    if(a.op==="reverse")stack.items.reverse();
    if(a.op==="undo")stack.items=undo.pop()||[];
    if(a.op==="close"){stack.active=false;stack.items=[];undo=[];}
    stack.undo=undo.length>0;
    stackState=structuredClone(stack);
    renderStack();
  }
  window.__TAURI__={
    core:{invoke:async(name,p={})=>{
      if(name==="snapshot")return {...structuredClone(empty?{boards:[],apps:{},devices:["PC"],total:0,undo:false}:lib.info()),...current};
      if(name==="browse")return empty?{ids:[],items:[]}:structuredClone(lib.query(p.q));
      if(name==="detail")return structuredClone(lib.get(p.id));
      if(name==="cards")return p.ids.map(lib.get);
      if(name==="change")return lib.op(p.action);
      if(name==="stack_action")return queue(p.action);
      if(name==="preferences") {
        current.prefs={...p.prefs};
        if(p.start){current.needsSetup=false;current.recording=p.record;}
      }
      if(name==="pause")current.recording=p.minutes===0;
      if(name==="picture")return new ArrayBuffer(0);
      return null;
    }},
    event:{listen:async(name,fn)=>handlers.set(name,fn)}
  };
})();
