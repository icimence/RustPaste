"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const core = require("../ui/core.js");

test("six-digit OTPs are not colors",()=>{
  for(const value of ["#112233","aa00ff","#FFaa11"])assert.equal(core.kindOf(value),"color");
  for(const value of ["112233","#fff","#ffaa1122","rgb(0,0,0)","https://a b", "javascript:run()"])assert.equal(core.kindOf(value),"text");
  assert.equal(core.kindOf("https://example.com"),"link");
});
test("layout fits the reference and compact mode has a continuous resize threshold",()=>{
  const regular=core.layout(1280,700,0);
  assert.equal(regular.side,228);
  assert.equal(regular.gap,23);
  assert.equal(regular.height,315);
  assert.equal(core.layout(1280,700,187).compact,true);
  assert.equal(core.layout(1280,700,188).compact,false);
  for(const [w,h] of [[400,340],[1366,768],[2560,1440],[3840,2160]]) {
    const l=core.layout(w,h,520);
    assert.ok(l.height+2*l.inset<=h);
    assert.ok(l.side+2*l.gap<w);
  }
});
test("large history keeps a bounded visible window",()=>{
  for(const offset of [0,25000,1500000,2400005]) {
    const [a,b]=core.visibleSlice(offset,1920,240,10000);
    assert.ok(a>=0 && b<=10000 && b-a<=15);
    assert.ok(a<=Math.floor(offset/240));
    assert.ok(b>=Math.min(10000,Math.floor((offset+1920)/240)));
  }
});
test("keyboard selection range keeps its anchor when reversing",()=>{
  const s=new core.Selection();
  s.setIds(["a","b","c","d"]);
  s.pick(1);s.pick(3,true);
  assert.deepEqual(s.idsInOrder(),["b","c","d"]);
  s.pick(0,true);
  assert.deepEqual(s.idsInOrder(),["a","b"]);
  s.pick(3,false,true);
  assert.deepEqual(s.idsInOrder(),["a","b","d"]);
  s.setIds(["d","a","c"],true);
  assert.deepEqual(s.idsInOrder(),["d","a"]);
  s.setIds([],true);
  assert.equal(s.current,undefined);
  s.setIds(["c"],true);
  assert.deepEqual(s.idsInOrder(),["c"]);
});
test("reordering preserves relative order and can append",()=>{
  assert.deepEqual(core.reordered(["b","c","d","a"],["d","a"],"b"),["d","a","b","c"]);
  assert.deepEqual(core.reordered(["b","c","d"],["b"],""),["c","d","b"]);
});
test("filter groups intersect across title, app, time, pinboard and OCR",()=>{
  const item={history:false,app:"work",title:"Alpha",kind:"image",board:"B",device:"PC",time:1000,ocr:"Map café"};
  const query={search:true,text:"map   ALPHA",tags:[{type:"app",value:"work"},{type:"date",after:1,before:2000},{type:"type",value:"text"},{type:"type",value:"image"}]};
  assert.equal(core.matches(item,query,{},[]),true);
  assert.equal(core.matches(item,query,{},[{id:"B",locked:true}]),false);
  query.tags.push({type:"device",value:"Other"});
  assert.equal(core.matches(item,query,{},[]),false);
});
test("date ranges use local calendar boundaries",()=>{
  const anchor=new Date(2024,2,3,21);
  const range=core.range("lastMonth",anchor);
  assert.deepEqual(range,{after:+new Date(2024,1,1),before:+new Date(2024,2,1)});
  assert.equal(core.range("week",anchor).after,+new Date(2024,1,26));
  assert.equal(core.range("today",anchor).before,+new Date(2024,2,4));
});
