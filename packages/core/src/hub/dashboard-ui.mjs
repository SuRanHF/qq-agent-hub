/**
 * Dynamic, theme-aware web dashboard template for QQ Agent Hub.
 * Zero hardcoded bot names or personal lore; plugin tabs appear dynamically based on loaded plugins.
 */
export const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>QQ Agent Hub · 控制面板</title>
<style>
:root{
  --bg:#f4f6fb;--side:#ffffff;--card:#ffffff;--card-sub:#f8fafc;--border:#e2e8f0;
  --text:#0f172a;--muted:#64748b;--pri:#2563eb;--pri-soft:#dbeafe;--ok:#16a34a;--ok-soft:#dcfce7;
  --warn:#d97706;--warn-soft:#fef3c7;--danger:#dc2626;--danger-soft:#fee2e2;
  --shadow:0 1px 3px rgba(15,23,42,.06),0 1px 2px rgba(15,23,42,.04);
}
html.dark{
  --bg:#0b1120;--side:#0f172a;--card:#111c31;--card-sub:#16233b;--border:#1e293b;
  --text:#e2e8f0;--muted:#94a3b8;--pri:#60a5fa;--pri-soft:#1e3a8a;--ok:#4ade80;--ok-soft:#14532d;
  --warn:#fbbf24;--warn-soft:#451a03;--danger:#f87171;--danger-soft:#450a0a;
  --shadow:0 2px 6px rgba(0,0,0,.35);
}
*{box-sizing:border-box}
body{margin:0;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:var(--bg);color:var(--text)}
.app{display:flex;min-height:100vh}
.side{width:240px;flex:0 0 240px;background:var(--side);border-right:1px solid var(--border);padding:18px 12px;display:flex;flex-direction:column;gap:14px}
.brand{display:flex;align-items:center;gap:10px;padding:4px 8px}
.brand-logo{width:34px;height:34px;border-radius:10px;background:linear-gradient(135deg,#2563eb,#06b6d4);color:#fff;display:grid;place-items:center;font-weight:700}
.brand h1{font-size:15px;margin:0}
.brand .sub{font-size:12px;color:var(--muted)}
.nav{display:flex;flex-direction:column;gap:4px}
.nav-btn{border:0;background:transparent;color:var(--text);text-align:left;padding:9px 12px;border-radius:9px;cursor:pointer;display:flex;align-items:center;justify-content:space-between;font-size:13.5px}
.nav-btn:hover{background:var(--card-sub)}
.nav-btn.active{background:var(--pri-soft);color:var(--pri);font-weight:600}
.main{flex:1;padding:22px 26px;max-width:1360px}
.top{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-bottom:18px}
.top h2{margin:0;font-size:20px}
.top p{margin:2px 0 0;color:var(--muted);font-size:13px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px;margin-bottom:16px}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px;box-shadow:var(--shadow);margin-bottom:16px}
.card-head{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px}
.card-title{margin:0;font-size:15px}
.view{display:none}.view.active{display:block}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px}
.badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:12px;background:var(--card-sub);border:1px solid var(--border);color:var(--muted)}
.badge.ok{background:var(--ok-soft);color:var(--ok);border-color:transparent}
.badge.warn{background:var(--warn-soft);color:var(--warn);border-color:transparent}
.badge.pri{background:var(--pri-soft);color:var(--pri);border-color:transparent}
.badge.danger{background:var(--danger-soft);color:var(--danger);border-color:transparent}
.dot{width:7px;height:7px;border-radius:50%;background:currentColor}
button{border:1px solid transparent;border-radius:8px;padding:7px 12px;background:var(--pri);color:#fff;cursor:pointer;font-size:13px}
button.sec{background:var(--card-sub);color:var(--text);border-color:var(--border)}
button.okbtn{background:var(--ok)}
button.red{background:var(--danger)}
button.sm{padding:4px 9px;font-size:12px}
.sw{width:40px;height:22px;border-radius:999px;background:#94a3b8;border:0;position:relative;padding:0;cursor:pointer}
.sw::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .16s}
.sw.on{background:var(--ok)}.sw.on::after{transform:translateX(18px)}
input,select{padding:7px 10px;border:1px solid var(--border);border-radius:8px;background:var(--card-sub);color:var(--text);font-size:13px}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:9px 8px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:12px}
.muted{color:var(--muted);font-size:12.5px}
.salon-box{border:1px solid var(--border);border-radius:10px;padding:10px 12px;background:var(--card-sub);margin-bottom:8px}
.salon-msg{margin-top:4px}.salon-who{font-weight:600}
.mem-txt{max-width:440px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.mem-txt.open{white-space:pre-wrap;word-break:break-word}
.stickers{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px}
.st{border:1px solid var(--border);border-radius:8px;padding:6px;text-align:center;font-size:12px;background:var(--card-sub)}
.st img{max-width:100%;height:86px;object-fit:contain;border-radius:6px}
.toast{position:fixed;right:20px;bottom:20px;background:#0f172a;color:#fff;padding:10px 14px;border-radius:9px;opacity:0;pointer-events:none;transition:opacity .2s;z-index:99}
.toast.show{opacity:1}
@media(max-width:860px){.app{flex-direction:column}.side{width:100%;border-right:0;border-bottom:1px solid var(--border)}}
</style>
</head>
<body>
<div class="app">
  <aside class="side">
    <div class="brand">
      <div class="brand-logo">QH</div>
      <div><h1>QQ Agent Hub</h1><div class="sub">MIT Modular Multi-Bot</div></div>
    </div>
    <nav class="nav" id="navMenu">
      <button class="nav-btn active" data-tab="overview"><span>📊 总览看板</span></button>
      <button class="nav-btn" data-tab="groups"><span>💬 群聊策略</span><span class="badge" id="groupsCnt">0</span></button>
      <button class="nav-btn" data-tab="memory"><span>🧠 共享记忆</span><span class="badge" id="memCnt">0</span></button>
      <button class="nav-btn" data-tab="plugins"><span>🧩 插件管理</span><span class="badge" id="pluginsCnt">0</span></button>
    </nav>
    <div style="margin-top:auto" class="row">
      <button class="sec sm" onclick="toggleTheme()">🌓 切换明暗主题</button>
      <button class="sec sm" onclick="load(true)">🔄 刷新</button>
    </div>
  </aside>
  <main class="main">
    <div class="top">
      <div><h2 id="pageTitle">总览看板</h2><p id="pageSub">实时查看所有机器人的连接状态、群策略与已启用插件</p></div>
    </div>
    <div id="viewsContainer">
      <section class="view active" id="view-overview">
        <div class="grid" id="bots"></div>
        <div class="card">
          <div class="card-head"><h2 class="card-title">群策略概览</h2><button class="sec sm" onclick="switchTab('groups')">查看全部</button></div>
          <div id="overviewGroups" class="muted">加载中...</div>
        </div>
      </section>

      <section class="view" id="view-groups">
        <div class="card">
          <div class="card-head">
            <h2 class="card-title">群聊与共聊策略</h2>
            <button class="sec sm" onclick="refreshGroups()">刷新群列表</button>
          </div>
          <div style="overflow:auto">
            <table>
              <thead><tr><th>群名称</th><th>群号</th><th>人数</th><th>在线机器人</th><th>回复模式</th><th>AI共聊</th><th>默认传话群</th><th>群互动</th></tr></thead>
              <tbody id="groupsRows"></tbody>
            </table>
          </div>
        </div>
      </section>

      <section class="view" id="view-memory">
        <div class="card">
          <div class="card-head">
            <h2 class="card-title">共享记忆（<span id="memShown">0</span> / <span id="memTotal">0</span> 条）</h2>
          </div>
          <div class="row">
            <select id="memScope" onchange="loadMem()"><option value="">全部作用域</option></select>
            <select id="memFilterBot" onchange="loadMem()"><option value="">全部机器人</option></select>
            <select id="memFilterVis" onchange="loadMem()"><option value="">全部可见级</option><option value="family">全家共享</option><option value="whisper">私密记忆</option></select>
            <input id="memQ" placeholder="搜索关键词..." style="min-width:200px" oninput="debMem()" onkeydown="if(event.key==='Enter')loadMem()"/>
            <button class="sec" onclick="clearMemFilter()">重置</button>
          </div>
          <div class="row">
            <select id="memBot"></select>
            <select id="memVis"><option value="family">共享 (family)</option><option value="whisper">仅该机器人 (whisper)</option></select>
            <input id="memText" placeholder="输入新增记忆内容..." style="min-width:260px" onkeydown="if(event.key==='Enter')addMem()"/>
            <button onclick="addMem()">写入记忆</button>
          </div>
          <div style="overflow:auto">
            <table><thead><tr><th>ID</th><th>作用域</th><th>机器人</th><th>可见级</th><th>内容</th><th>操作</th></tr></thead><tbody id="mems"></tbody></table>
          </div>
        </div>
      </section>

      <section class="view" id="view-plugins">
        <div class="card">
          <div class="card-head"><h2 class="card-title">可选功能插件清单</h2></div>
          <p class="muted" style="margin-top:0">核心可零插件独立运行；如需五子棋、AI翻唱、语音、梗百科、表情包库或社交联动，可通过 <code>npx qq-agent-hub plugin enable &lt;id&gt;</code> 启用。</p>
          <div style="overflow:auto">
            <table><thead><tr><th>插件 ID</th><th>包名</th><th>安装状态</th><th>启用状态</th><th>说明</th></tr></thead><tbody id="pluginRows"></tbody></table>
          </div>
        </div>
      </section>

      <!-- Plugin-specific interactive panels rendered on demand when enabled -->
      <section class="view" id="view-salon">
        <div class="card">
          <div class="card-head">
            <h2 class="card-title">💬 机器人真实 QQ 互动 <span id="salonState" class="badge">待机</span></h2>
            <button class="sec sm" onclick="refreshTopo()">刷新拓扑</button>
          </div>
          <div id="topoBox" class="card" style="background:var(--card-sub);box-shadow:none">加载中...</div>
          <div class="row">
            <select id="salonTarget"><option value="auto|">自动选择</option></select>
            <select id="salonInit"><option value="">随机先开口</option></select>
            <input id="salonTopic" placeholder="可选：指定话题..." style="min-width:220px" onkeydown="if(event.key==='Enter')triggerSalon()"/>
            <button onclick="triggerSalon()">发起互动</button>
          </div>
          <div id="salonList"></div>
        </div>
      </section>

      <section class="view" id="view-social">
        <div class="card">
          <div class="card-head"><h2 class="card-title">👋 好友与加群审批</h2></div>
          <div class="row">
            <select id="socPolicy" onchange="setSocPolicy()">
              <option value="trusted_auto">熟人自动通过（陌生人待审）</option>
              <option value="ask_all">全部手动审批</option>
              <option value="all_auto">全部自动通过</option>
            </select>
            <button class="sec" onclick="pollDoubt()">扫描过滤箱申请</button>
          </div>
          <div style="overflow:auto">
            <table><thead><tr><th>编号</th><th>机器人</th><th>类型</th><th>申请人</th><th>群</th><th>留言</th><th>状态</th><th>操作</th></tr></thead><tbody id="socRows"></tbody></table>
          </div>
        </div>
      </section>

      <section class="view" id="view-radar">
        <div class="card">
          <div class="card-head"><h2 class="card-title">🤖 外部 AI 识别雷达</h2></div>
          <div style="overflow:auto">
            <table><thead><tr><th>成员 / 尾号</th><th>AI 概率</th><th>状态</th><th>命中特征</th><th>操作</th></tr></thead><tbody id="aiRows"></tbody></table>
          </div>
        </div>
      </section>

      <section class="view" id="view-wiki">
        <div class="card">
          <div class="card-head"><h2 class="card-title">📖 离线梗百科（<span id="wikiCnt">0</span> 条）</h2></div>
          <div class="row">
            <input id="wikiQ" placeholder="搜梗名 / 别名 / 标签..." style="min-width:240px" onkeydown="if(event.key==='Enter')searchWiki()"/>
            <button onclick="searchWiki()">查询梗</button>
            <button class="sec" onclick="syncWiki()">增量同步</button>
          </div>
          <div id="wikiRes" class="salon-box" style="white-space:pre-wrap"></div>
        </div>
        <div class="card">
          <div class="card-head"><h2 class="card-title">🎭 表情包图库抽样</h2></div>
          <div id="stickers" class="stickers"></div>
        </div>
      </section>

      <section class="view" id="view-sing">
        <div class="card">
          <div class="card-head"><h2 class="card-title">🎤 AI 翻唱队列与状态</h2></div>
          <div id="singBox" class="muted">加载中...</div>
        </div>
      </section>
    </div>
  </main>
</div>
<div id="toastBox" class="toast"></div>
<script>
try{var _tm=localStorage.getItem('qq_hub_theme');var _dk=_tm==='dark'||(!_tm&&window.matchMedia&&window.matchMedia('(prefers-color-scheme:dark)').matches);document.documentElement.classList.toggle('dark',!!_dk);}catch(e){}
let BOT_NAMES={};
let TAB_META={
  overview:['总览看板','实时查看所有机器人的连接状态、群策略与已启用插件'],
  groups:['群聊策略','按群切换「自由聊天 / 仅@」、AI友好共聊与默认传话群'],
  memory:['共享记忆','按作用域与机器人筛选或增删共享记忆'],
  plugins:['插件管理','查看核心与可选插件的安装及启用状态']
};
let ACTIVE_NAV_IDS=new Set(Object.keys(TAB_META));
let memTimer=null, toastTimer=null;

function esc(s){return String(s??'').replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function showToast(msg){var b=document.getElementById('toastBox');b.textContent=msg;b.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(function(){b.classList.remove('show');},2500);}
function toggleTheme(){var d=document.documentElement.classList.toggle('dark');try{localStorage.setItem('qq_hub_theme',d?'dark':'light');}catch(e){}}
function switchTab(tab){
  if(!TAB_META[tab]) tab='overview';
  document.querySelectorAll('#navMenu .nav-btn').forEach(function(b){b.classList.toggle('active',b.dataset.tab===tab);});
  document.querySelectorAll('.view').forEach(function(v){v.classList.toggle('active',v.id==='view-'+tab);});
  document.getElementById('pageTitle').textContent=TAB_META[tab][0];
  document.getElementById('pageSub').textContent=TAB_META[tab][1];
}
document.getElementById('navMenu').addEventListener('click',function(e){var b=e.target.closest('.nav-btn');if(b&&b.dataset.tab)switchTab(b.dataset.tab);});

async function syncMeta(){
  const meta=await (await fetch('/api/dashboard-meta')).json();
  BOT_NAMES={};
  const bots=meta.bots||[];
  bots.forEach(function(b){BOT_NAMES[b.id]=b.displayName||b.id;});
  const fillSelect=function(el, includeAll){
    if(!el) return;
    const prev=el.value;
    let html=includeAll?'<option value="">全部机器人</option>':'';
    bots.forEach(function(b){html+='<option value="'+esc(b.id)+'">'+esc(b.displayName||b.id)+'</option>';});
    el.innerHTML=html;
    if(prev&&[...el.options].some(function(o){return o.value===prev;}))el.value=prev;
  };
  fillSelect(document.getElementById('memFilterBot'),true);
  fillSelect(document.getElementById('memBot'),false);
  fillSelect(document.getElementById('salonInit'),true);

  const navMenu=document.getElementById('navMenu');
  (meta.navs||[]).forEach(function(n){
    if(!n||!n.id||ACTIVE_NAV_IDS.has(n.id))return;
    ACTIVE_NAV_IDS.add(n.id);
    TAB_META[n.id]=[n.title||n.label||n.id, n.subtitle||'插件面板'];
    const btn=document.createElement('button');
    btn.className='nav-btn';
    btn.dataset.tab=n.id;
    btn.innerHTML='<span>'+esc((n.icon||'🧩')+' '+(n.label||n.id))+'</span>';
    navMenu.appendChild(btn);
  });

  const plist=meta.catalog||[];
  document.getElementById('pluginsCnt').textContent=plist.filter(function(x){return x.enabled;}).length+'/'+plist.length;
  document.getElementById('pluginRows').innerHTML=plist.map(function(p){
    var inst=p.installed?'<span class="badge ok">已安装</span>':'<span class="badge">未安装</span>';
    var en=p.enabled?'<span class="badge pri">已启用</span>':'<span class="badge">已关闭</span>';
    return '<tr><td><code>'+esc(p.id)+'</code></td><td><code>'+esc(p.package)+'</code></td><td>'+inst+'</td><td>'+en+'</td><td class="muted">'+esc(p.description||'')+'</td></tr>';
  }).join('');
}

function renderGroups(items){
  document.getElementById('groupsCnt').textContent=items.length;
  document.getElementById('overviewGroups').innerHTML=items.length?items.slice(0,6).map(function(g){
    var tags=[g.mode==='free'?'<span class="badge ok">自由聊天</span>':'<span class="badge">仅@回复</span>'];
    if(g.aiFriendly)tags.push('<span class="badge pri">AI共聊</span>');
    if(g.defaultRelay)tags.push('<span class="badge warn">默认传话群</span>');
    return '<div class="row" style="margin-bottom:6px"><b>'+esc(g.groupName)+'</b> <code>'+esc(g.groupId)+'</code> '+tags.join(' ')+'</div>';
  }).join(''):'<div class="muted">暂未检测到 QQ 群</div>';
  document.getElementById('groupsRows').innerHTML=items.length?items.map(function(g){
    var isFree=g.mode==='free', nextMode=isFree?'at':'free';
    return '<tr><td><b>'+esc(g.groupName)+'</b></td><td><code>'+esc(g.groupId)+'</code></td><td>'+(g.memberCount||'-')+'</td>'+
      '<td class="muted">'+esc((g.botNames||[]).join('、')||'-')+'</td>'+
      '<td><button class="sm '+(isFree?'okbtn':'sec')+'" data-gact="mode" data-gid="'+esc(g.groupId)+'" data-val="'+nextMode+'">'+(isFree?'自由聊天':'仅@回复')+'</button></td>'+
      '<td><button class="sw '+(g.aiFriendly?'on':'')+'" data-gact="aiFriendly" data-gid="'+esc(g.groupId)+'" data-val="'+(!g.aiFriendly)+'"></button></td>'+
      '<td><button class="sw '+(g.defaultRelay?'on':'')+'" data-gact="defaultRelay" data-gid="'+esc(g.groupId)+'" data-val="'+(!g.defaultRelay)+'"></button></td>'+
      '<td><button class="sw '+(g.salonEnabled?'on':'')+'" data-gact="salonEnabled" data-gid="'+esc(g.groupId)+'" data-val="'+(!g.salonEnabled)+'"></button></td></tr>';
  }).join(''):'<tr><td colspan="8" class="muted">暂无可用群信息</td></tr>';
}
async function loadGroups(refresh){const d=await (await fetch('/api/groups'+(refresh?'?refresh=1':''))).json();renderGroups(d.items||[]);}
async function refreshGroups(){await loadGroups(true);showToast('群列表已刷新');}
document.getElementById('groupsRows').addEventListener('click',async function(e){
  var b=e.target.closest('[data-gact]');if(!b)return;
  var body={groupId:b.dataset.gid};body[b.dataset.gact]=b.dataset.gact==='mode'?b.dataset.val:(b.dataset.val==='true');
  var r=await (await fetch('/api/groups',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).json();
  if(r.items)renderGroups(r.items);showToast('群设置已更新');
});

function debMem(){clearTimeout(memTimer);memTimer=setTimeout(loadMem,200);}
function clearMemFilter(){document.getElementById('memScope').value='';document.getElementById('memFilterBot').value='';document.getElementById('memFilterVis').value='';document.getElementById('memQ').value='';loadMem();}
async function loadMem(){
  const qs=new URLSearchParams({limit:'200'});
  ['memScope','memFilterBot','memFilterVis','memQ'].forEach(function(id,i){const k=['scope','bot','vis','q'][i];const v=document.getElementById(id).value.trim();if(v)qs.set(k,v);});
  const ms=await (await fetch('/api/memory?'+qs.toString())).json();
  document.getElementById('memCnt').textContent=ms.total??ms.items.length;
  document.getElementById('memTotal').textContent=ms.total??ms.items.length;
  document.getElementById('memShown').textContent=ms.items.length;
  const sel=document.getElementById('memScope'),prev=sel.value;
  sel.innerHTML='<option value="">全部作用域</option>'+(ms.scopes||[]).map(function(s){return '<option value="'+esc(s.scope)+'">'+esc(s.label)+' ('+s.count+')</option>';}).join('');
  if(prev&&[...sel.options].some(function(o){return o.value===prev;}))sel.value=prev;
  document.getElementById('mems').innerHTML=ms.items.length?ms.items.map(function(m){
    return '<tr><td>'+m.id+'</td><td><span class="badge">'+esc(m.scopeLabel||m.scope)+'</span></td><td>'+esc(BOT_NAMES[m.bot_id]||m.bot_id)+'</td><td>'+esc(m.visibility==='family'?'共享':'私密')+'</td><td><div class="mem-txt">'+esc(m.text)+'</div></td><td><button class="red sm" data-delmem="'+m.id+'">删</button></td></tr>';
  }).join(''):'<tr><td colspan="6" class="muted">暂无记录</td></tr>';
}
document.getElementById('mems').addEventListener('click',async function(e){
  var t=e.target.closest('.mem-txt');if(t){t.classList.toggle('open');return;}
  var d=e.target.closest('[data-delmem]');if(d){await fetch('/api/memory?id='+d.dataset.delmem,{method:'DELETE'});loadMem();showToast('已删除');}
});
async function addMem(){const text=document.getElementById('memText').value.trim();if(!text)return;await fetch('/api/memory',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({botId:document.getElementById('memBot').value,visibility:document.getElementById('memVis').value,scope:document.getElementById('memScope').value||'global',text})});document.getElementById('memText').value='';loadMem();showToast('记忆已写入');}

async function loadOptionalPanels(){
  if(ACTIVE_NAV_IDS.has('salon')){
    const r=await fetch('/api/bot-salon?limit=12');
    if(r.ok){
      const d=await r.json();const st=d.status||{};const topo=d.topology||{groups:[],friendPairs:[],unpairedBots:[]};
      document.getElementById('salonState').textContent=st.running?'进行中':'待机';
      document.getElementById('topoBox').textContent='好友互通对：'+(topo.friendPairs||[]).length+' ｜ 共享群：'+(topo.groups||[]).length;
      document.getElementById('salonList').innerHTML=(d.sessions||[]).map(function(s){return '<div class="salon-box"><b>'+esc(s.topic)+'</b>'+(s.messages||[]).map(function(m){return '<div class="salon-msg"><span class="salon-who">'+esc(m.botName)+'：</span>'+esc(m.text)+'</div>';}).join('')+'</div>';}).join('')||'<div class="muted">暂无互动记录</div>';
    }
  }
  if(ACTIVE_NAV_IDS.has('social')){
    const rs=await fetch('/api/social');
    if(rs.ok){
      const d=await rs.json();
      document.getElementById('socPolicy').value=d.policy||'trusted_auto';
      const items=d.items||[];
      document.getElementById('socRows').innerHTML=items.length?items.map(function(r){
        var act=r.status==='pending'?'<button class="okbtn sm" data-socid="'+r.id+'" data-socapp="true">同意</button> <button class="red sm" data-socid="'+r.id+'" data-socapp="false">拒绝</button>':esc(r.decided_by||'-');
        return '<tr><td>#'+r.id+'</td><td>'+esc(r.bot_name)+'</td><td>'+esc(r.req_kind)+'</td><td>'+esc(r.user_nick)+' (<code>'+esc(r.user_id)+'</code>)</td><td>'+esc(r.group_name||r.group_id||'-')+'</td><td>'+esc(r.comment||'-')+'</td><td>'+esc(r.status)+'</td><td>'+act+'</td></tr>';
      }).join(''):'<tr><td colspan="8" class="muted">暂无申请记录</td></tr>';
    }
  }
  if(ACTIVE_NAV_IDS.has('radar')){
    const ra=await fetch('/api/ai-radar');
    if(ra.ok){
      const d=await ra.json();const items=d.items||[];
      document.getElementById('aiRows').innerHTML=items.length?items.map(function(a){
        var u=esc(a.uin);
        return '<tr><td><b>'+esc(a.nick||'-')+'</b> <span class="badge">'+esc(a.maskedUin)+'</span></td><td><b>'+a.score+'%</b></td><td>'+esc(a.manual_state)+'</td><td class="muted">'+esc((a.reasons||[]).join('、')||'-')+'</td><td><button class="okbtn sm" data-aiuin="'+u+'" data-aiact="friendly_ai">友好AI</button> <button class="sec sm" data-aiuin="'+u+'" data-aiact="human">真人</button> <button class="sec sm" data-aiuin="'+u+'" data-aiact="clear">重置</button></td></tr>';
      }).join(''):'<tr><td colspan="5" class="muted">暂未捕获到可疑外部 AI</td></tr>';
    }
  }
  if(ACTIVE_NAV_IDS.has('wiki')){
    const rw=await fetch('/api/memewiki?q=');if(rw.ok){const wk=await rw.json();document.getElementById('wikiCnt').textContent=wk.count||0;if(!document.getElementById('wikiQ').value.trim())document.getElementById('wikiRes').textContent=(wk.items||[]).map(function(x){return '【'+x.title+'】'+(x.usage||x.summary||'');}).join('\\n\\n');}
    const rs=await fetch('/api/stickers');if(rs.ok){const sk=await rs.json();document.getElementById('stickers').innerHTML=(sk.items||[]).slice(0,24).map(function(s){return '<div class="st"><img src="/api/stickers/file?path='+encodeURIComponent(s.file)+'"/><div>['+esc(s.bot)+'] '+esc(s.tag)+'</div></div>';}).join('');}
  }
  if(ACTIVE_NAV_IDS.has('sing')){
    const rg=await fetch('/api/sing');if(rg.ok){const sg=await rg.json();document.getElementById('singBox').textContent=JSON.stringify(sg,null,2);}
  }
}
document.getElementById('socRows').addEventListener('click',function(e){var b=e.target.closest('[data-socid]');if(b)decideSoc(Number(b.dataset.socid),b.dataset.socapp==='true');});
document.getElementById('aiRows').addEventListener('click',function(e){var b=e.target.closest('[data-aiact]');if(b)markAi(b.dataset.aiuin,b.dataset.aiact);});
async function refreshTopo(){await fetch('/api/bot-salon',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'refresh'})});loadOptionalPanels();}
async function triggerSalon(){await fetch('/api/bot-salon',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({initiator:document.getElementById('salonInit').value,topic:document.getElementById('salonTopic').value.trim()})});document.getElementById('salonTopic').value='';loadOptionalPanels();}
async function setSocPolicy(){await fetch('/api/social',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'policy',friendPolicy:document.getElementById('socPolicy').value})});showToast('审批策略已更新');}
async function pollDoubt(){await fetch('/api/social',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'poll_doubt'})});loadOptionalPanels();}
async function decideSoc(id,approve){await fetch('/api/social',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'decide',id,approve})});loadOptionalPanels();}
async function markAi(uin,action){await fetch('/api/ai-radar',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({uin,action})});loadOptionalPanels();}
async function searchWiki(){const q=document.getElementById('wikiQ').value.trim();const d=await (await fetch('/api/memewiki?q='+encodeURIComponent(q))).json();document.getElementById('wikiRes').textContent=(d.items||[]).map(function(x){return '【'+x.title+'】'+(x.usage||x.summary||'');}).join('\\n\\n')||'未查到相关梗';}
async function syncWiki(){const r=await (await fetch('/api/memewiki/sync',{method:'POST'})).json();document.getElementById('wikiRes').textContent=r.started?'已在后台增量同步...':(r.reason||'同步未启动');}

async function load(manual){
  try{
    await syncMeta();
    const st=await (await fetch('/api/status')).json();
    document.getElementById('bots').innerHTML=(st.bots||[]).map(function(b){
      var badge=b.connected?'<span class="badge ok"><span class="dot"></span> 在线</span>':'<span class="badge danger"><span class="dot"></span> 离线</span>';
      return '<div class="card"><div class="card-head" style="margin-bottom:8px"><b>'+esc(b.displayName)+' ('+esc(b.id)+')</b> '+badge+'</div>'+
        '<div class="muted">QQ：<code>'+esc(b.selfId||'-')+'</code> · 引擎：'+esc(b.engine||'-')+'</div>'+
        '<div class="muted" style="margin-bottom:10px">模型：'+esc(b.model||'-')+' · 会话：'+b.sessions+'</div>'+
        '<button class="sec sm" data-reconn="'+esc(b.id)+'">重连通道</button></div>';
    }).join('')||'<div class="card muted">未配置启用中的机器人</div>';
    await Promise.all([loadGroups(false), loadMem(), loadOptionalPanels()]);
    if(manual) showToast('面板已刷新');
  }catch(e){console.error('dashboard load error',e);}
}
document.getElementById('bots').addEventListener('click',async function(e){
  var b=e.target.closest('[data-reconn]');if(!b)return;
  await fetch('/api/bot/reconnect',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({botId:b.dataset.reconn})});
  showToast('正在重连...');setTimeout(load,800);
});
load(); setInterval(load, 10000);
</script>
</body>
</html>`;
