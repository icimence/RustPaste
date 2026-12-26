"use strict";
// Pure selection, search and layout rules shared by the panel and browser tests.
const Core = (() => {
  const colors = ["#ff383c","#ff8d19","#f9ba00","#34c759","#0088ff","#cb30df","#ff2d55","#8e8e93"];
  const clamp = (n,lo,hi) => Math.max(lo, Math.min(n,hi));
  const norm = s => (s || "").trim().toLowerCase();
  function kindOf(value) {
    const text = value.trim();
    if (/^#[a-f0-9]{6}$/i.test(text) || (/^[a-f0-9]{6}$/i.test(text) && /[a-f]/i.test(text))) return "color";
    if (/^https?:\/\/[^\s]+$/i.test(text) && URL.canParse(text)) return "link";
    return "text";
  }
  function inkFor(value) {
    const hex = value.replace(/^#/,"");
    const [r,g,b] = [0,2,4].map(i=>parseInt(hex.slice(i,i+2),16));
    return (r*299+g*587+b*114)>142000 ? "#17181ac7" : "#ffffffed";
  }
  function relative(then, compact, en, now = Date.now()) {
    const d = Math.max(0,now-then);
    const minutes = Math.floor(d/60000);
    if (!minutes) return en ? "now" : "刚刚";
    const parts = [[525600,"year","y","年"],[43200,"month","mo","个月"],[10080,"week","w","周"],[1440,"day","d","天"],[60,"hour","h","小时"],[1,"minute","m","分钟"]];
    const [unit,name,short,zh] = parts.find(([n])=>minutes >= n);
    const n = Math.floor(minutes / unit);
    if (compact) return n + (en ? short : zh);
    if (unit === 1440 && n === 1) return en ? "yesterday" : "昨天";
    if (unit === 10080 && n === 1) return en ? "last week" : "上周";
    if (unit === 43200 && n === 1) return en ? "last month" : "上个月";
    return en ? n+" "+name+(n===1?"":"s")+" ago" : n+" "+zh+"前";
  }
  function range(name, now = new Date()) {
    const midnight = new Date(now.getFullYear(),now.getMonth(),now.getDate());
    const add = n => new Date(midnight.getFullYear(), midnight.getMonth(), midnight.getDate()+n).getTime();
    const monday = -((midnight.getDay()+6)%7);
    const month = n => new Date(now.getFullYear(), now.getMonth()+n,1).getTime();
    const [after,before] = {
      today:[add(0),add(1)], yesterday:[add(-1),add(0)],
      week:[add(monday),add(monday+7)], lastWeek:[add(monday-7),add(monday)],
      month:[month(0),month(1)], lastMonth:[month(-1),month(0)],
      year:[new Date(now.getFullYear(),0,1).getTime(),new Date(now.getFullYear()+1,0,1).getTime()]
    }[name] || [0,Number.MAX_SAFE_INTEGER];
    return {after,before};
  }
  function layout(width, height, preferred) {
    const inset = width < 520 ? 5 : 8;
    const wanted = preferred || Math.round(clamp(width * .178, 212, 240));
    const side = Math.round(clamp(wanted,100,Math.max(100,Math.min(520,height-104,width-42))));
    const gap = Math.round(clamp(side * .10,14,34));
    const toolbar = Math.round(clamp(side * .28,48,74));
    return {side,gap,toolbar,compact:side<188, inset, step:side+gap, height:side+toolbar+gap};
  }
  function visibleSlice(start, width, step, length) {
    const first = clamp(Math.floor(start / step)-3,0,Math.max(0,length-1));
    return [first,Math.min(length,first+Math.ceil(width/step)+7)];
  }
  function matches(item, q, apps, boards) {
    if (!q.search) return q.board ? item.board===q.board : item.history;
    const board = boards.find(b=>b.id===item.board);
    if (board?.locked) return false;
    const test = {
      app: t=>t.value===item.app,
      type: t=>t.value===item.kind,
      board: t=>t.value===item.board,
      device: t=>t.value===item.device,
      date: t=>item.time>=t.after && item.time<t.before
    };
    for (const key of Object.keys(test)) {
      const group = q.tags.filter(t=>t.type===key);
      if (group.length && !group.some(test[key])) return false;
    }
    if (!q.text.trim()) return true;
    const tokens = norm(q.text).split(/\s+/);
    const haystack = [item.title,item.caption,item.text,item.ocr,item.app,apps[item.app]?.label,item.device,board?.title].join(" ").toLowerCase();
    return tokens.every(t=>haystack.includes(t));
  }
  function reordered(ids, moving, before) {
    const selection = new Set(moving);
    const keep = ids.filter(id=>!selection.has(id));
    const index = keep.indexOf(before);
    keep.splice(index===-1 ? keep.length : index,0,...moving);
    return keep;
  }
  class Selection {
    constructor() { this.setIds([]); }
    setIds(ids, keep=false, preferred=null) {
      const old = this.ids?.[this.index];
      const anchor = this.ids?.[this.anchor];
      this.ids = ids;
      let i = preferred ? ids.indexOf(preferred) : -1;
      if (i===-1 && keep) i = ids.indexOf(old);
      if (i===-1) i = keep ? Math.max(0,Math.min(this.index||0,ids.length-1)) : 0;
      this.index = ids.length ? i : -1;
      const before = this.selected;
      this.selected = new Set(keep && !preferred ? ids.filter(id=>before?.has(id)) : []);
      if (this.selected.size && !this.selected.has(ids[this.index])) this.index=ids.indexOf(this.selected.values().next().value);
      this.anchor = keep && !preferred && ids.includes(anchor) ? ids.indexOf(anchor) : this.index;
      if (!this.selected.size && this.index>=0) this.selected.add(ids[this.index]);
    }
    pick(i,extend=false,toggle=false) {
      if (!this.ids.length) return;
      const j = clamp(i,0,this.ids.length-1);
      this.index = j;
      const id = this.ids[j];
      if (extend) {
        const a = Math.min(j,this.anchor), b = Math.max(j,this.anchor);
        this.selected = new Set(this.ids.slice(a,b+1));
      } else {
        this.anchor = j;
        if (!toggle) this.selected = new Set([id]);
        else if (!this.selected.has(id)) this.selected.add(id);
        else if (this.selected.size>1) {
          this.selected.delete(id);
          this.anchor = this.index = this.ids.indexOf([...this.selected].at(-1));
        }
      }
    }
    all() { this.selected = new Set(this.ids); }
    idsInOrder() { return this.ids.filter(id=>this.selected.has(id)); }
    get current() { return this.ids[this.index]; }
  }
  function combo(event) {
    const names = ["Control","Shift","Alt","Meta"];
    if (names.includes(event.key)) return "";
    const key = event.code?.replace(/^(Key|Digit)/,"") || event.key.toUpperCase();
    return [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift",key].filter(Boolean).join("+");
  }
  return {colors,clamp,norm,kindOf,inkFor,relative,range,layout,visibleSlice,matches,reordered,Selection,combo};
})();
if (typeof module !== "undefined") module.exports = Core;
