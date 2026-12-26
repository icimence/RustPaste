"use strict";
const keepOptions=()=>[[1,tr("1 天","1 Day")],[7,tr("1 周","1 Week")],[30,tr("1 个月","1 Month")],[365,tr("1 年","1 Year")],[0,tr("永久","Forever")]];
let pendingSettings=Promise.resolve();
function savePrefs(values,start=false,record=false){
  const work=async()=>{
    const next={...prefs,...values};
    await api("preferences",{prefs:next,start,record});
    prefs=next;
    if(start){
      activeBoard="";resetQuery();
    }
    await refresh({reset:start});
  };
  const step=pendingSettings.then(work);
  pendingSettings=step.catch(()=>{});
  return step;
}
function settingRow(label,control,help="") {
  const row=el("div","setting");
  const name=el("div","setting-title");
  name.append(el("div","",label));
  if(help)name.append(el("small","",help));
  if(control && !control.hasAttribute("aria-label"))control.setAttribute("aria-label",label);
  row.append(name);
  if(control)row.append(control);
  return row;
}
function options(items,value,select) {
  const box=el("select");
  for(const [key,label] of items) {
    const opt=el("option","",label);
    opt.value=String(key);
    box.append(opt);
  }
  box.value=String(value);
  if(select)box.onchange=async()=>{
    const chosen=items.find(([k])=>String(k)===box.value);
    if(!chosen)return;
    box.disabled=true;
    try{await select(chosen[0]);value=chosen[0];}
    catch(e){box.value=String(value);throw e;}
    finally{box.disabled=false;}
  };
  return box;
}
function switchBox(field){
  const b=button("",null,"switch");
  b.role="switch";
  b.setAttribute("aria-checked",String(prefs[field]));
  b.onclick=async()=>{
    b.disabled=true;
    try {
      await savePrefs({[field]:!prefs[field]});
      b.setAttribute("aria-checked",String(prefs[field]));
    } finally {b.disabled=false;}
  };
  return b;
}
function group(...rows) {
  const box=el("div","group");box.append(...rows.filter(Boolean));return box;
}
function welcome(){
  const heading=el("div","welcome-title");
  heading.append(sourceBadge({label:"RustPaste",icon:"rustpaste"},"logo"),el("h1","",tr("欢迎使用 RustPaste","Welcome to RustPaste")));
  const steps=el("div","first-steps");
  const tip=(symbol,title,body)=>{
    const line=el("div","step");
    const labels=el("div");
    labels.append(el("strong","",title),el("p","",body));
    line.append(icon(symbol),labels);
    return line;
  };
  steps.append(
    tip("copy",tr("照常复制","Copy as usual"),tr("记录文字、链接、图像和文件路径。","Save text, links, images and file paths.")),
    tip("history",state.shortcut?tr("按 "+keys(prefs.shortcut)+" 唤起面板","Open with "+keys(prefs.shortcut)):tr("从托盘图标打开","Open from the system tray"),tr("键入搜索，空格查看，方向键选择，回车粘贴。","Type to search. Use Space to look closer, arrows to select and Enter to paste.")),
    tip("pin",tr("把常用内容拖到收藏板","Keep favorites on a pinboard"),tr("点击 + 新建收藏板。固定的内容不会随历史记录过期。","Use + to create a pinboard. Pinned items stay when history expires."))
  );
  const keep=options(keepOptions(),prefs.keep);
  const plain=el("p","privacy-note",tr("历史记录在本机加密保存。部分应用不会标记密码等敏感内容，可在隐私设置中排除这些应用。","History is encrypted on this PC. Some apps do not mark sensitive data. You can exclude these apps in Privacy."));
  const controls=el("div","dialog-actions");
  let saving=false;
  const finish=async record=>{
    if(saving)return;
    saving=true;
    start.disabled=true;later.disabled=true;
    try {
      await savePrefs({keep:Number(keep.value)},true,record);
      modal.oncancel=null;
      modal.close("done");
      await openDeck();
    }finally{saving=false;start.disabled=!state.listener;later.disabled=false;}
  };
  const later=button(tr("暂不记录","Keep Paused"),()=>finish(false),"secondary");
  const start=button(tr("开始记录","Start Recording"),()=>finish(true),"primary");
  start.disabled=!state.listener;
  controls.append(later,start);
  installDialog("welcome",[heading,steps,group(settingRow(tr("历史保留时间","Keep history"),keep)),plain,controls]);
  modal.oncancel=e=>{e.preventDefault();finish(false);};
  if(!state.listener)report(tr("系统剪贴板通知不可用，请重启后再开启记录。","Clipboard notifications unavailable. Please restart."));
  if(state.listener)start.focus();
}
function paneGeneral() {
  const keep=options(keepOptions(),prefs.keep,async value=>{
    const shorter=value!==0 && (prefs.keep===0||value<prefs.keep);
    if (shorter && state.total) {
      const apply=await ask(tr("缩短历史保存时间？","Shorten history retention?"),tr("超过新期限的历史将被清除，固定内容不受影响。这项操作无法撤销。","Older history will be erased. Pinned items will remain. This cannot be undone."),tr("应用并清除","Apply and Erase"),null,true);
      if(apply)await savePrefs({keep:value});
      settings("general");
    } else await savePrefs({keep:value});
  });
  const language=options([["zh","简体中文"],["en","English"]],prefs.lang,async value=>{
    await savePrefs({lang:value});settings("general");
  });
  const appearance=options([["system",tr("跟随系统","Automatic")],["light",tr("浅色","Light")],["dark",tr("深色","Dark")]],prefs.theme,value=>savePrefs({theme:value}));
  return [
    group(settingRow(tr("语言","Language"),language),settingRow(tr("外观","Appearance"),appearance),
      settingRow(tr("面板高度","Panel height"),button(tr("恢复默认","Reset"),()=>savePrefs({size:0}),"secondary"),tr("拖动面板上沿可切换到紧凑模式。","Drag the top edge down to enter Compact Mode."))),
    group(settingRow(tr("登录时启动","Launch at sign-in"),switchBox("startup")),
      settingRow(tr("直接粘贴到应用","Paste directly to other apps"),switchBox("direct"),tr("关闭后只会复制，不发送 Ctrl + V。","When off, content is copied without sending Ctrl + V.")),
      settingRow(tr("总是粘贴为纯文本","Always paste as plain text"),switchBox("plain"))),
    group(settingRow(tr("保留历史","Keep history"),keep,tr("过期和清空历史时都会保留固定内容。","Pinned items stay even when history is cleared.")),
      settingRow(tr("剪贴板历史","Clipboard history"),button(tr("清空历史…","Erase History…"),eraseHistory,"secondary"),state.total+tr(" 条记录"," items"))),
  ];
}
function exclusions(){
  const holder=el("div","group exclusions");
  const entries=el("div","ignored-list");
  const update=async ignored=>{
    await savePrefs({ignored});draw();
  };
  function draw(){
    entries.replaceChildren();
    for(const key of prefs.ignored) {
      const row=el("div","ignored-item");
      const source=state.apps[key]||{label:key};
      row.append(sourceBadge(source,"tiny-icon"),el("span","",key),iconBtn("minus",tr("移除","Remove"),()=>update(prefs.ignored.filter(v=>v!==key))));
      entries.append(row);
    }
  }
  draw();
  const form=el("form","ignored-form");
  const input=el("input","field");
  input.placeholder=tr("应用文件名，如 app.exe","App name, e.g. app.exe"); input.maxLength=128;
  async function add(name) {
    const key=name?.trim().toLowerCase();
    if(!key)return;
    if(/[\\/:*?"<>|]/.test(key)){report(tr("请输入可执行文件名","Enter an executable name"));return;}
    if(!prefs.ignored.includes(key))await update([...prefs.ignored,key]);
    input.value="";
  }
  form.onsubmit=e=>{e.preventDefault();add(input.value);};
  form.append(input,iconBtn("plus",tr("添加","Add"),()=>add(input.value)));
  if(native)form.append(iconBtn("folder",tr("选择应用","Choose application"),async()=>add(await api("pick_app"))));
  holder.append(settingRow(tr("忽略应用","Ignore Applications"),null,tr("以后从下列应用复制的内容将不会保存。","Future copies from these applications are ignored.")),entries,form);
  return holder;
}
function panePrivacy(){
  return [
    group(settingRow(tr("屏幕共享时显示","Show during screen sharing"),switchBox("screen"),tr("关闭后请求 Windows 在支持的截图与录屏中隐藏面板。","When off, ask Windows to hide RustPaste from supported capture tools.")),
      settingRow(tr("生成链接预览","Generate link previews"),switchBox("previews"),tr("将访问复制的公开 HTTPS 链接，可能触发一次性链接或访问统计。","Visits public HTTPS links you copy. This may activate one-time or tracked links.")),
      settingRow(tr("在图像中搜索文字","Search inside images"),switchBox("ocr"),tr("由 Windows 的本机文字识别组件完成。","Uses Windows text recognition on this device."))),
    group(settingRow(tr("忽略机密内容","Ignore confidential content"),switchBox("confidential"),tr("跳过来源应用标为机密的内容，无法检测所有密码。","Skip items marked as confidential. Not every app marks passwords.")),
      settingRow(tr("忽略临时内容","Ignore transient content"),switchBox("transient"),tr("跳过标记为临时的数据。","Skip data marked as temporary."))),
    exclusions()
  ];
}
const shortcutFields=["shortcut","stackKey","nextBoard","prevBoard"];
function shortcutSetter(field) {
  const b=button(keys(prefs[field]),null,"secondary binding");
  b.onclick=()=>{
    b.classList.add("capturing");
    b.textContent=tr("按下快捷键…","Press shortcut…");
    b.focus();
  };
  b.onblur=()=>{b.classList.remove("capturing");b.textContent=keys(prefs[field]);};
  b.onkeydown=async e=>{
    if(!b.classList.contains("capturing"))return;
    e.preventDefault();e.stopPropagation();
    if(e.key==="Escape"){b.blur();return;}
    const value=Core.combo(e);
    if(!value)return;
    if(!e.ctrlKey&&!e.altKey || !/^(Key[A-Z]|Digit[0-9]|F([1-9]|1[01])|Space|Arrow(Left|Right|Up|Down))$/.test(e.code)) {
      b.textContent=tr("需要 Ctrl 或 Alt","Use Ctrl or Alt");return;
    }
    try {
      if(shortcutFields.some(k=>k!==field && prefs[k]===value))throw tr("快捷键不能重复","Shortcut already in use");
      await savePrefs({[field]:value});
      $(".dialog-error",modal)?.remove();
    }finally{b.blur();}
  };
  return b;
}
function paneKeys(){
  const mod=field=>options([["Ctrl","Ctrl"],["Alt","Alt"],["Shift","Shift"]],prefs[field],async value=>{
    const other=field==="quick"?"plainKey":"quick";
    await savePrefs(prefs[other]===value?{[field]:value,[other]:prefs[field]}:{[field]:value});
    settings("keys");
  });
  const reset=async()=>{
    const next={};
    for(const k of [...shortcutFields,"quick","plainKey"])next[k]=defaultPrefs[k];
    await savePrefs(next);settings("keys");
  };
  return [
    group(settingRow(tr("唤起 RustPaste","Activate RustPaste"),shortcutSetter("shortcut"),native&&!state.shortcut?tr("快捷键被占用，请更换。","Shortcut unavailable. Choose a different one."):""),
      settingRow(tr("唤起粘贴栈","Activate Paste Stack"),shortcutSetter("stackKey"),native&&!state.stackShortcut?tr("快捷键被占用，请更换。","Shortcut unavailable. Choose a different one."):""),
      settingRow(tr("上一个收藏板","Previous Pinboard"),shortcutSetter("prevBoard")),
      settingRow(tr("下一个收藏板","Next Pinboard"),shortcutSetter("nextBoard"))),
    group(settingRow(tr("快速粘贴","Quick Paste"),mod("quick"),tr("按住后配合 1 到 9。","Hold and press 1 through 9.")),
      settingRow(tr("纯文本模式","Plain Text mode"),mod("plainKey"),tr("按住后回车或双击。","Hold when pressing Enter or double-clicking."))),
    button(tr("恢复默认快捷键","Restore Defaults"),reset,"secondary"),
    group(...[
      ["快速查看","Quick Look",tr("空格","Space")],["直接粘贴","Paste","Enter"],["编辑 · 重命名 · 新建","Edit · Rename · New","Ctrl E · R · N"],
      ["搜索 · 筛选","Search · Filters","Ctrl F"],["跳转至原列表","Show in List","Ctrl G"],["批量选择","Extend Selection","Shift ← →"],
      ["新建收藏板","New Pinboard","Ctrl ⇧ N"],["暂停 · 恢复","Pause · Resume","Ctrl T"],
      ["粘贴整个栈","Paste All","Ctrl Alt ⇧ V"],["撤销","Undo","Ctrl Z"],["锁定收藏板","Lock Pinboards","Ctrl ⇧ L"]
    ].map(([zh,en,key])=>settingRow(tr(zh,en),el("small","",key))))
  ];
}
function paneAbout(){
  const info=el("div","about");
  info.append(sourceBadge({label:"RustPaste",icon:"rustpaste"},"logo"),el("h2","","RustPaste"),el("p","","1.0.0 · Windows"),
    el("p","",tr("使用键盘在剪贴板、收藏板与粘贴栈之间操作。","Keyboard-first clipboard history, pinboards and a paste stack.")));
  return [info];
}
function settings(tab="general") {
  const panes=[
    ["general","settings",tr("通用","General"),paneGeneral],
    ["privacy","finger",tr("隐私","Privacy"),panePrivacy],
    ["keys","key",tr("快捷键","Shortcuts"),paneKeys],
    ["sync","cloud",tr("同步与备份","Sync & Backup"),()=>paneSync()],
    ["about","info",tr("关于","About"),paneAbout]
  ];
  const side=el("nav","settings-nav"), section=el("section","settings-body");
  const actions=el("div","titlebar");
  actions.append(iconBtn("close",tr("关闭","Close"),()=>modal.close()));
  side.append(actions);
  for(const [id,svg,title,component] of panes) {
    const b=button(title,()=>settings(id),id===tab?"chosen":"",svg);
    side.append(b);
    if(id===tab) {
      section.append(el("h2","",title),...component().filter(Boolean));
    }
  }
  installDialog("settings",[side,section]);
}
async function verifyBoard(id,navigate=true) {
  if(!native)return false;
  const verified=await api("verify",{board:id,locked:null});
  if(verified){await refresh();if(navigate)await switchBoard(id);}
  return verified;
}
async function lockAll() {
  if(!native||!state.unlocked)return;
  await api("lock_all");await refresh();
}
async function setBoardLock(board) {
  const title=board.locked?tr("移除锁定？","Remove lock?"):tr("锁定收藏板？","Lock Pinboard?");
  const description=board.locked?tr("其中的记录将重新出现在历史与搜索结果中。","Items will return to history and search."):tr("内容将退出历史和搜索。使用 Windows Hello 验证身份后可以查看。离开面板 3 分钟、电脑锁屏或睡眠时会重新锁定。","Items will be hidden from history and search. Verify with Windows Hello to view them. Locks again after three minutes away, sleep or screen lock.");
  if(!await ask(title,description,tr("继续","Continue")))return;
  if(await api("verify",{board:board.id,locked:!board.locked}))await refresh();
}

function paneSync() {

  const connections=state.connections||[];
  const personal=connections.find(c=>!c.board);
  const name=el("input","field device-name");
  name.maxLength=60;
  name.value=prefs.device;
  name.onchange=async()=>{
    if (!name.value.trim()){name.value=prefs.device;return;}
    await savePrefs({device:name.value.trim()});
  };
  const create=(op,label)=>button(label,()=>connectionDialog(op),"secondary");
  return [
    group(settingRow(tr("此设备名称","Device name"),name,tr("用于识别新复制内容的来源。","Identifies new items from this device."))),
    el("p","",tr("将文件夹放在 OneDrive 等已同步位置，在另一台电脑上用 RustPaste 连接同一个 Connect.rpsync。每分钟检查一次变化。不会连接 Paste 账户。","Use a folder already synced by OneDrive or another provider. Open its Connect.rpsync on another PC with RustPaste. Changes are checked every minute. No Paste account is used.")),
    ...connections.map(c=>{
      const holder=el("div","group connection");
      const actions=el("div","row-actions");
      const now=button(tr("现在同步","Sync Now"),async()=>{
        now.disabled=true;
        try {
          await api("sync_action",{action:{op:"sync",id:c.id}});
          await refresh();settings("sync");
        }finally{now.disabled=false;}
      },"secondary");
      actions.append(now,button(tr("断开","Disconnect"),()=>disconnectFolder(c),"secondary"));
      const label=c.board ? boardOf(c.board)?.title : tr("个人同步","Personal Sync");
      const permission=c.board?(c.owner?tr("所有者","Owner"):c.writable?tr("可编辑","Can edit"):tr("只读","Read only")):tr("仅个人历史和普通收藏板","Private history and regular pinboards");
      const path=el("p","sync-path",c.path+"\\Connect.rpsync");
      holder.append(settingRow(label,actions,permission),path);
      holder.append(el("small","",tr("上次同步  ","Last sync  ")+new Date(c.lastSync).toLocaleString()));
      return holder;
    }),
    group(
      !personal && settingRow(tr("个人同步","Personal Sync"),create("create",tr("新建…","Create…")),tr("普通收藏板与历史，不含锁定板及共享板。","History and regular pinboards, excluding locked and shared pinboards.")),
      !personal && settingRow(tr("连接个人资料库","Connect a library"),create("join",tr("连接…","Connect…"))),
      settingRow(tr("加入共享收藏板","Join a shared pinboard"),create("joinShared",tr("加入…","Join…")),tr("要共享自己的收藏板，请右键点击板名。","To share a pinboard you own, right-click its name."))),
    group(settingRow(tr("加密备份","Encrypted backup"),create("backup",tr("导出…","Export…")),tr("导出历史和未锁定的收藏板。文件仅保留路径。","Includes history and unlocked boards. Files are kept as paths.")),
      settingRow(tr("恢复备份","Restore backup"),create("restore",tr("导入…","Import…")),tr("保留现有内容，只添加缺失的条目。","Your existing items stay. Only missing items are added.")))
  ];
}
async function connectionDialog(op,board=null) {
  const title=({
    backup:tr("导出加密备份","Export encrypted backup"),
    restore:tr("恢复备份","Restore a backup"),
    join:tr("连接个人同步","Connect a personal library"),
    joinShared:tr("加入共享收藏板","Join a shared pinboard"),
    create:board?tr("共享“"+board.title+"”","Share “"+board.title+"”"):tr("开启个人同步","Enable personal sync")
  })[op];
  const copy={
    backup:tr("选择保存位置并保管密码。忘记密码后无法恢复此备份。锁定收藏板不会导出。","Choose a location and save your password separately. Locked pinboards are excluded. Lost passwords cannot be recovered."),
    restore:tr("将导入你选择的 RustPaste 备份。不会替换同一编号的记录。","Import a RustPaste backup. Items already present in this library are not replaced."),
    join:tr("选择另一台电脑创建的 Connect.rpsync。本机历史和普通收藏板将合并到同一资料库，之后的修改与删除也会同步。","Choose Connect.rpsync from your other PC. Local history and regular pinboards will merge with that library. Later edits and deletions sync as well."),
    joinShared:tr("选择共享目录里的 Connect.rpsync。可编辑的板会同步你修改和删除的内容。请只加入信任的目录。","Choose Connect.rpsync in a trusted shared folder. If you can edit, your changes and removals sync too."),
    create:board?tr("将在所选目录创建加密子目录。仅共享此收藏板。将目录访问权限和密码分别交给你信任的成员。文件夹权限由存储服务管理。","An encrypted subfolder will contain only this pinboard. Grant folder access to trusted members and share the password separately. Your storage provider manages folder permissions."):tr("将在所选目录创建加密子目录。能访问该目录且知道密码的人可以读取和更改历史与普通收藏板，包括删除内容。请只选择个人目录。","An encrypted subfolder will be created. Anyone with access and the password can read, change and delete history and regular pinboards. Choose a private folder.")
  };
  const field=placeholder=>{const input=el("input","field");input.type="password";input.placeholder=placeholder;input.autocomplete="new-password";input.maxLength=1024;return input;};
  const first=field(tr("独立密码，至少 10 个字符","Separate password, at least 10 characters"));
  const confirm=field(tr("再次输入密码","Confirm password"));
  const newPassword=op==="create"||op==="backup";
  const edit=options([[false,tr("只读","Read only")],[true,tr("允许编辑","Can edit")]],false);
  const content=el("div","sync-inputs");
  content.append(el("p","",copy[op]),first);
  if(newPassword)content.append(confirm);
  if(board)content.append(settingRow(tr("其他成员","Other members"),edit));
  const controls=el("div","dialog-actions");
  const proceed=button(op==="create"?tr("选择文件夹…","Choose folder…"):tr("选择文件…","Choose file…"),async()=>{
    if(Array.from(first.value).length<10){report(tr("密码至少 10 个字符","Use at least 10 characters."));return;}
    if(newPassword&&first.value!==confirm.value){report(tr("两次输入的密码不同","The passwords do not match."));return;}
    proceed.disabled=true;
    const password=first.value;
    first.value=confirm.value="";
    try {
      const count=await api("sync_action",{action:{op,board:board?.id||"",editable:edit.value==="true",password}});
      if (count===null) return;
      await refresh();
      modal.close();
      if(["restore","backup"].includes(op))notice(tr("已处理 "+count+" 条记录",count+" items processed"));
      else settings("sync");
    }finally {proceed.disabled=false;}
  },"primary");
  controls.append(button(tr("取消","Cancel"),()=>settings("sync"),"secondary"),proceed);
  installDialog("question",[el("h2","",title),content,controls]);
  first.focus();
}
function shareBoard(board) {
  if(board.shared) settings("sync");else connectionDialog("create",board);
}
async function disconnectFolder(connection){
  if(!await ask(tr("断开同步？","Disconnect sync?"),tr("本机副本与目录里的文件都会保留。要阻止其他人访问，请另外更改共享目录的权限。","Local copies and files in the folder will remain. To revoke access, update permissions with the folder provider."),tr("断开","Disconnect")))return;
  await api("sync_action",{action:{op:"disconnect",id:connection.id}});
  await refresh();settings("sync");
}
