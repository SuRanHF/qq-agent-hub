/**
 * Dynamic, theme-aware web dashboard template for QQ Agent Hub.
 * Styled to iOS 26 Liquid Glass / Apple HIG standards with zero emoji (pure linear SVG icons).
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
  --font-sans:-apple-system,BlinkMacSystemFont,"SF Pro Display","SF Pro Text","PingFang SC","Helvetica Neue","Microsoft YaHei",sans-serif;
  --font-mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Monaco,Consolas,monospace;
  --bg:#F2F2F7;
  --bg-mesh:radial-gradient(760px 440px at 8% -4%,rgba(0,122,255,.11),transparent 62%),radial-gradient(660px 400px at 94% 4%,rgba(88,86,214,.09),transparent 60%);
  --side-bg:rgba(255,255,255,.74);
  --side-border:rgba(60,60,67,.11);
  --topbar-bg:rgba(242,242,247,.76);
  --card:rgba(255,255,255,.90);
  --card-solid:#FFFFFF;
  --card-sub:#F2F2F7;
  --card-border:rgba(60,60,67,.09);
  --hairline:rgba(60,60,67,.13);
  --fg:#1C1C1E;
  --fg-sec:#636366;
  --fg-ter:#8E8E93;
  --accent:#007AFF;
  --accent-hover:#0066D6;
  --accent-soft:rgba(0,122,255,.12);
  --accent-fg:#007AFF;
  --ok:#34C759;
  --ok-soft:rgba(52,199,89,.14);
  --warn:#FF9500;
  --warn-soft:rgba(255,149,0,.14);
  --danger:#FF3B30;
  --danger-soft:rgba(255,59,48,.13);
  --sw-off:rgba(120,120,128,.24);
  --sw-on:#34C759;
  --seg-bg:rgba(118,118,128,.12);
  --seg-active:#FFFFFF;
  --seg-shadow:0 2px 6px rgba(0,0,0,.11),0 1px 1px rgba(0,0,0,.04);
  --shadow:0 1px 2px rgba(0,0,0,.04),0 8px 24px rgba(0,0,0,.035);
  --r-card:18px;
  --r-inner:12px;
  --r-nav:12px;
  --r-input:11px;
  --toast-bg:rgba(28,28,30,.92);
  --toast-fg:#FFFFFF;
}
html.dark{
  --bg:#000000;
  --bg-mesh:radial-gradient(760px 440px at 10% -6%,rgba(10,132,255,.18),transparent 62%),radial-gradient(640px 400px at 92% 4%,rgba(94,92,230,.14),transparent 60%);
  --side-bg:rgba(28,28,30,.76);
  --side-border:rgba(255,255,255,.10);
  --topbar-bg:rgba(12,12,14,.74);
  --card:rgba(28,28,30,.88);
  --card-solid:#1C1C1E;
  --card-sub:#2C2C2E;
  --card-border:rgba(255,255,255,.09);
  --hairline:rgba(84,84,88,.48);
  --fg:#FFFFFF;
  --fg-sec:#AEAEB2;
  --fg-ter:#8E8E93;
  --accent:#0A84FF;
  --accent-hover:#2B96FF;
  --accent-soft:rgba(10,132,255,.18);
  --accent-fg:#409CFF;
  --ok:#30D158;
  --ok-soft:rgba(48,209,88,.18);
  --warn:#FF9F0A;
  --warn-soft:rgba(255,159,10,.18);
  --danger:#FF453A;
  --danger-soft:rgba(255,69,58,.18);
  --sw-off:rgba(120,120,128,.38);
  --sw-on:#30D158;
  --seg-bg:rgba(118,118,128,.24);
  --seg-active:#3A3A3C;
  --seg-shadow:0 2px 8px rgba(0,0,0,.35);
  --shadow:0 4px 20px rgba(0,0,0,.38);
  --toast-bg:rgba(44,44,46,.95);
  --toast-fg:#FFFFFF;
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;padding:0;min-height:100%}
body{
  background-color:var(--bg);background-image:var(--bg-mesh);background-attachment:fixed;
  color:var(--fg);font:14px/1.5 var(--font-sans);
  -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
}
.ico{width:17px;height:17px;flex-shrink:0;stroke:currentColor;fill:none;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.ico-sm{width:14px;height:14px}
.mono{font-family:var(--font-mono);font-size:12px;color:var(--fg-ter);font-variant-numeric:tabular-nums}
code{font-family:var(--font-mono);font-size:12px;background:var(--card-sub);color:var(--fg-sec);padding:2px 7px;border-radius:7px;border:0.5px solid var(--card-border)}

.app{display:flex;min-height:100vh}
.side-wrap{width:270px;flex:0 0 270px;padding:14px 0 14px 14px;position:sticky;top:0;height:100vh;z-index:30}
.side{
  height:100%;background:var(--side-bg);
  backdrop-filter:blur(28px) saturate(180%);-webkit-backdrop-filter:blur(28px) saturate(180%);
  border:0.5px solid var(--side-border);border-radius:22px;padding:14px;
  display:flex;flex-direction:column;gap:4px;box-shadow:var(--shadow);overflow-y:auto;
}
.brand{display:flex;align-items:center;gap:11px;padding:6px 8px 14px;margin-bottom:4px;border-bottom:0.5px solid var(--hairline)}
.brand-logo{
  width:36px;height:36px;border-radius:11px;background:linear-gradient(145deg,#007AFF,#5856D6);
  color:#fff;display:grid;place-items:center;flex-shrink:0;box-shadow:0 6px 16px rgba(0,122,255,.28);
}
.brand h1{font-size:15px;font-weight:700;letter-spacing:-.015em;margin:0;line-height:1.2}
.brand .sub{font-size:11.5px;color:var(--fg-ter);margin-top:2px}
.nav-sec{font-size:11px;font-weight:600;color:var(--fg-ter);padding:10px 10px 3px;letter-spacing:.02em}
.nav{display:flex;flex-direction:column;gap:3px;flex:1}
.nav-btn{
  border:0;background:transparent;color:var(--fg-sec);text-align:left;
  padding:9px 11px;border-radius:var(--r-nav);cursor:pointer;
  display:flex;align-items:center;justify-content:space-between;gap:8px;
  font:500 13.5px/1.25 var(--font-sans);transition:all .16s ease;width:100%;
}
.nav-btn:hover{background:color-mix(in srgb,var(--fg) 5%,transparent);color:var(--fg)}
.nav-btn.active{background:var(--accent-soft);color:var(--accent-fg);font-weight:600}
.nav-left{display:flex;align-items:center;gap:10px;min-width:0}
.pill-num{
  background:color-mix(in srgb,var(--fg) 7%,transparent);color:var(--fg-sec);
  font-size:11.5px;padding:1.5px 8px;border-radius:999px;font-weight:600;font-variant-numeric:tabular-nums;
}
.nav-btn.active .pill-num{background:color-mix(in srgb,var(--accent) 16%,transparent);color:var(--accent-fg)}
.side-foot{
  margin-top:10px;padding:12px 6px 2px;border-top:0.5px solid var(--hairline);
  display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--fg-ter);
}
.online-pill{display:inline-flex;align-items:center;gap:6px;font-variant-numeric:tabular-nums}
.dot{width:7px;height:7px;border-radius:50%;background:currentColor;display:inline-block}

.main{flex:1;min-width:0;display:flex;flex-direction:column}
.topbar{
  position:sticky;top:0;z-index:20;background:var(--topbar-bg);
  backdrop-filter:blur(24px) saturate(160%);-webkit-backdrop-filter:blur(24px) saturate(160%);
  border-bottom:0.5px solid var(--hairline);padding:16px 28px 14px;
  display:flex;align-items:flex-end;justify-content:space-between;gap:14px;flex-wrap:wrap;
}
.topbar h2{margin:0;font-size:25px;font-weight:700;letter-spacing:-.025em;line-height:1.18}
.topbar p{margin:3px 0 0;color:var(--fg-sec);font-size:13px}
.content{padding:20px 28px 40px;max-width:1360px;width:100%;margin:0 auto}
.view{display:none;flex-direction:column;gap:18px}.view.active{display:flex}

.sec-head{font-size:12.5px;font-weight:600;color:var(--fg-sec);margin:0 0 8px 6px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
.card{
  background:var(--card);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);
  border:0.5px solid var(--card-border);border-radius:var(--r-card);box-shadow:var(--shadow);overflow:hidden;
}
.card-pad{padding:18px 20px}
.card-head{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap}
.card-title{margin:0;font-size:15px;font-weight:600;display:flex;align-items:center;gap:8px;letter-spacing:-.01em}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
.muted{color:var(--fg-sec);font-size:12.5px}

.bot-card{
  background:var(--card);border:0.5px solid var(--card-border);border-radius:var(--r-card);
  padding:16px 18px;box-shadow:var(--shadow);display:flex;flex-direction:column;gap:12px;
}
.bot-top{display:flex;align-items:center;justify-content:space-between;gap:10px}
.bot-id{display:flex;align-items:center;gap:11px;min-width:0}
.avatar{width:38px;height:38px;border-radius:12px;display:grid;place-items:center;color:#fff;font-weight:700;font-size:15px;flex-shrink:0}
.av-0{background:linear-gradient(145deg,#3B82F6,#007AFF)}
.av-1{background:linear-gradient(145deg,#FF9F0A,#F59E0B)}
.av-2{background:linear-gradient(145deg,#6366F1,#5856D6)}
.av-3{background:linear-gradient(145deg,#EC4899,#FF375F)}
.bot-name{font-size:15px;font-weight:600;letter-spacing:-.01em}
.bot-meta{font-size:12px;color:var(--fg-ter);margin-top:1px}
.bot-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:10px;border-top:0.5px solid var(--hairline);font-size:12.5px;color:var(--fg-sec)}

.list-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 20px;position:relative;flex-wrap:wrap}
.list-row + .list-row::before{content:"";position:absolute;top:0;left:20px;right:20px;height:0.5px;background:var(--hairline)}
.row-main{min-width:0;flex:1}
.row-title{font-size:14.5px;font-weight:600;display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.row-sub{font-size:12.5px;color:var(--fg-sec);margin-top:2px}

.badge{display:inline-flex;align-items:center;gap:5px;padding:2.5px 9px;border-radius:999px;font-size:11.5px;font-weight:600;background:var(--card-sub);color:var(--fg-sec);white-space:nowrap}
.badge.ok{background:var(--ok-soft);color:var(--ok)}
.badge.warn{background:var(--warn-soft);color:var(--warn)}
.badge.pri{background:var(--accent-soft);color:var(--accent-fg)}
.badge.danger{background:var(--danger-soft);color:var(--danger)}

button{
  border:0;border-radius:999px;padding:7.5px 15px;background:var(--accent);color:#fff;cursor:pointer;
  font:600 13px/1.2 var(--font-sans);transition:transform .12s ease,background .15s ease;
  display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;
}
button:hover{background:var(--accent-hover)}
button:active{transform:scale(.97)}
button.sec{background:var(--card-sub);color:var(--fg)}
button.sec:hover{background:color-mix(in srgb,var(--fg) 9%,transparent)}
button.soft{background:var(--accent-soft);color:var(--accent-fg)}
button.okbtn{background:var(--ok-soft);color:var(--ok)}
button.red{background:var(--danger-soft);color:var(--danger)}
button.sm{padding:5.5px 11px;font-size:12px}

.segmented{display:inline-flex;padding:3px;border-radius:11px;background:var(--seg-bg);gap:2px;flex-wrap:wrap}
.seg-opt{border:0;background:transparent;color:var(--fg-sec);padding:5.5px 12px;border-radius:8.5px;font:600 12.5px/1.2 var(--font-sans);cursor:pointer;transition:all .16s ease}
.seg-opt:hover{background:transparent;color:var(--fg)}
.seg-opt.active{background:var(--seg-active);color:var(--fg);box-shadow:var(--seg-shadow)}

input,select{padding:7.5px 11px;border:1px solid transparent;border-radius:var(--r-input);background:var(--card-sub);color:var(--fg);font:500 13px/1.25 var(--font-sans);outline:none;transition:border-color .16s ease,background .16s ease}
input:focus,select:focus{border-color:var(--accent);background:var(--card-solid)}
.search-wrap{position:relative;display:inline-flex;align-items:center}
.search-wrap .ico{position:absolute;left:10px;color:var(--fg-ter);pointer-events:none}
.search-wrap input{padding-left:32px}

.sw{position:relative;display:inline-flex;align-items:center;width:50px;height:30px;border-radius:999px;background:var(--sw-off);border:0;padding:0;cursor:pointer;transition:background .22s cubic-bezier(.4,0,.2,1);flex-shrink:0}
.sw:hover{background:var(--sw-off)}.sw:active{transform:none}
.sw::after{content:"";position:absolute;top:2px;left:2px;width:26px;height:26px;border-radius:50%;background:#fff;box-shadow:0 2px 5px rgba(0,0,0,.18),0 0.5px 1px rgba(0,0,0,.1);transition:transform .22s cubic-bezier(.34,1.35,.64,1)}
.sw.on{background:var(--sw-on)}.sw.on:hover{background:var(--sw-on)}.sw.on::after{transform:translateX(20px)}
.sw.mixed{background:var(--warn)}.sw.mixed:hover{background:var(--warn)}.sw.mixed::after{transform:translateX(10px)}
.sw:disabled{opacity:.42;cursor:not-allowed}

.tbl-wrap{overflow:auto;border-radius:var(--r-inner)}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:11px 12px;border-bottom:0.5px solid var(--hairline);text-align:left;vertical-align:middle}
th{color:var(--fg-ter);font-weight:600;font-size:12px;background:color-mix(in srgb,var(--card-sub) 60%,transparent)}
tr:last-child td{border-bottom:0}

.friend-block{position:relative}
.friend-block + .friend-block::before{content:"";position:absolute;top:0;left:20px;right:20px;height:0.5px;background:var(--hairline)}
.friend-head{padding:15px 20px;display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
.friend-who{display:flex;align-items:center;gap:12px;min-width:220px;flex:1}
.friend-av{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;font-weight:700;font-size:14.5px;flex-shrink:0;background:var(--accent-soft);color:var(--accent-fg)}
.friend-av.fam{background:var(--ok-soft);color:var(--ok)}
.friend-av.blk{background:var(--danger-soft);color:var(--danger)}
.friend-ctrls,.grp-ctrls{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.ctrl-cell{display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--fg-sec)}
.priv-sub{margin:0 16px 16px;background:var(--card-sub);border-radius:var(--r-inner);padding:14px}
.priv-bot-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:10px;margin-top:10px}
.priv-bot-card{background:var(--card-solid);border:0.5px solid var(--card-border);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:9px}
.priv-bot-head{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.priv-bot-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;color:var(--fg-sec)}
.priv-bot-row select{padding:4.5px 8px;font-size:12px;border-radius:8px}

.salon-box{border-left:3px solid var(--accent);border-radius:0 var(--r-inner) var(--r-inner) 0;padding:12px 14px;background:var(--card-sub);margin-bottom:10px}
.salon-msg{margin-top:4px}.salon-who{font-weight:600;color:var(--accent-fg)}
.mem-txt{max-width:440px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.mem-txt.open{white-space:pre-wrap;word-break:break-word}
.stickers{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:12px}
.st{border:0.5px solid var(--card-border);border-radius:14px;padding:10px 8px;text-align:center;font-size:12px;background:var(--card-sub);color:var(--fg-sec)}
.st img{max-width:100%;height:84px;object-fit:contain;border-radius:8px;margin-bottom:6px}
.toast{
  position:fixed;right:24px;bottom:24px;background:var(--toast-bg);color:var(--toast-fg);
  backdrop-filter:blur(16px);padding:10px 18px;border-radius:999px;
  box-shadow:0 12px 32px rgba(0,0,0,.24);font-size:13px;font-weight:500;
  opacity:0;transform:translateY(10px);pointer-events:none;transition:all .22s cubic-bezier(.34,1.35,.64,1);z-index:99;
}
.toast.show{opacity:1;transform:translateY(0)}
@media(max-width:900px){
  .app{flex-direction:column}
  .side-wrap{width:100%;height:auto;position:static;padding:12px 12px 0}
  .nav{flex-direction:row;flex-wrap:wrap}.nav-sec{display:none}.nav-btn{width:auto}
  .topbar,.content{padding-left:16px;padding-right:16px}
}
</style>
</head>
<body>
<div class="app">
  <div class="side-wrap">
    <aside class="side">
      <div class="brand">
        <div class="brand-logo">
          <svg class="ico" style="width:19px;height:19px" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/></svg>
        </div>
        <div><h1>QQ Agent Hub</h1><div class="sub">MIT Modular Multi-Bot</div></div>
      </div>

      <nav class="nav" id="navMenu">
        <div class="nav-sec">核心控制</div>
        <button class="nav-btn active" data-tab="overview">
          <span class="nav-left"><svg class="ico" viewBox="0 0 24 24"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/></svg>总览看板</span>
        </button>
        <button class="nav-btn" data-tab="private">
          <span class="nav-left"><svg class="ico" viewBox="0 0 24 24"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>私聊控制</span>
          <span class="pill-num" id="privateCnt">0</span>
        </button>
        <button class="nav-btn" data-tab="groups">
          <span class="nav-left"><svg class="ico" viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>群聊策略</span>
          <span class="pill-num" id="groupsCnt">0</span>
        </button>
        <button class="nav-btn" data-tab="memory">
          <span class="nav-left"><svg class="ico" viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>共享记忆</span>
          <span class="pill-num" id="memCnt">0</span>
        </button>
        <button class="nav-btn" data-tab="plugins">
          <span class="nav-left"><svg class="ico" viewBox="0 0 24 24"><path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48 2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48 2.83-2.83"/></svg>插件管理</span>
          <span class="pill-num" id="pluginsCnt">0</span>
        </button>
      </nav>

      <div class="side-foot">
        <span class="online-pill"><span class="dot" id="onlineDot" style="color:var(--ok)"></span><span id="onlineSummary">检测中</span></span>
        <button class="sec sm" onclick="toggleTheme()">
          <svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
          <span id="themeText">深浅色</span>
        </button>
      </div>
    </aside>
  </div>

  <main class="main">
    <header class="topbar">
      <div><h2 id="pageTitle">总览看板</h2><p id="pageSub">实时查看所有机器人的连接状态、私聊策略、群策略与已启用插件</p></div>
      <button class="sec" onclick="load(true)">
        <svg class="ico ico-sm" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
        刷新数据
      </button>
    </header>

    <div class="content" id="viewsContainer">
      <section class="view active" id="view-overview">
        <div>
          <div class="sec-head"><span>机器人连接状态</span></div>
          <div class="grid" id="bots"></div>
        </div>
        <div>
          <div class="sec-head"><span>策略概览</span></div>
          <div class="card">
            <div class="list-row">
              <div class="row-main">
                <div class="row-title">私聊策略与好友管控</div>
                <div id="overviewPrivate" class="row-sub">加载中...</div>
              </div>
              <button class="soft sm" onclick="switchTab('private')">进入私聊控制</button>
            </div>
            <div class="list-row">
              <div class="row-main">
                <div class="row-title">群聊与共聊策略</div>
                <div id="overviewGroups" class="row-sub">加载中...</div>
              </div>
              <button class="sec sm" onclick="switchTab('groups')">查看全部</button>
            </div>
          </div>
        </div>
      </section>

      <section class="view" id="view-private">
        <div>
          <div class="sec-head"><span>全局私聊默认策略与手动管控</span></div>
          <div class="card">
            <div class="list-row">
              <div class="row-main">
                <div class="row-title">陌生人私聊默认处理</div>
                <div class="row-sub">控制未在白名单且未单独配置的陌生人发私聊时的默认行为（实时生效，不修改原始配置文件）</div>
              </div>
              <div class="row" style="margin:0">
                <div class="segmented" id="privStrangerSeg">
                  <button class="seg-opt active" data-stranger="ignore">完全不理</button>
                  <button class="seg-opt" data-stranger="chat_only">仅纯聊回复</button>
                </div>
                <button class="sec sm" onclick="refreshPrivate()">刷新好友</button>
              </div>
            </div>
            <div class="list-row">
              <div class="row" style="margin:0;width:100%">
                <input id="privAddUin" placeholder="手动添加 QQ 号（5~13位数字）" style="width:210px" onkeydown="if(event.key==='Enter')addPrivateUser()"/>
                <input id="privAddNote" placeholder="可选备注" style="width:170px" onkeydown="if(event.key==='Enter')addPrivateUser()"/>
                <select id="privAddReply">
                  <option value="default">回复：跟随默认</option>
                  <option value="true">回复：允许</option>
                  <option value="false">回复：屏蔽</option>
                </select>
                <select id="privAddTier">
                  <option value="default">权限：跟随默认</option>
                  <option value="chat_only">权限：仅纯聊</option>
                  <option value="media_only">权限：多媒体与记忆</option>
                  <option value="owner_full">权限：全权限</option>
                </select>
                <button onclick="addPrivateUser()">加入管控列表</button>
              </div>
            </div>
          </div>
        </div>

        <div>
          <div class="sec-head">
            <span>好友与私聊对象细控（全员统一 + 按单机器人覆盖）</span>
            <span class="mono" id="privShownCount">0 位对象</span>
          </div>
          <div class="card">
            <div class="list-row" style="padding-top:12px;padding-bottom:12px">
              <div class="search-wrap">
                <svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                <input id="privSearch" placeholder="搜索备注、昵称或 QQ 号..." style="width:220px" oninput="renderPrivate()"/>
              </div>
              <div class="segmented" id="privFilterSeg">
                <button class="seg-opt active" data-pfilter="all">全部</button>
                <button class="seg-opt" data-pfilter="custom">已自定义</button>
                <button class="seg-opt" data-pfilter="blocked">已屏蔽</button>
                <button class="seg-opt" data-pfilter="muted">闭嘴中</button>
                <button class="seg-opt" data-pfilter="friends">仅好友</button>
              </div>
            </div>
            <div id="privateRows"></div>
          </div>
        </div>
      </section>

      <section class="view" id="view-groups">
        <div>
          <div class="sec-head">
            <span>群聊与共聊策略</span>
            <button class="sec sm" onclick="refreshGroups()">刷新群列表</button>
          </div>
          <div class="card"><div id="groupsRows"></div></div>
        </div>
      </section>

      <section class="view" id="view-memory">
        <div class="card card-pad">
          <div class="card-head">
            <h2 class="card-title">共享记忆 <span class="badge"><span id="memShown">0</span> / <span id="memTotal">0</span> 条</span></h2>
          </div>
          <div class="row">
            <select id="memScope" onchange="loadMem()"><option value="">全部作用域</option></select>
            <select id="memFilterBot" onchange="loadMem()"><option value="">全部机器人</option></select>
            <select id="memFilterVis" onchange="loadMem()"><option value="">全部可见级</option><option value="family">共享记忆</option><option value="whisper">私密记忆</option></select>
            <div class="search-wrap" style="flex:1;min-width:200px">
              <svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input id="memQ" placeholder="搜索关键词..." style="width:100%" oninput="debMem()" onkeydown="if(event.key==='Enter')loadMem()"/>
            </div>
            <button class="sec sm" onclick="clearMemFilter()">重置</button>
          </div>
          <div class="row">
            <select id="memBot"></select>
            <select id="memVis"><option value="family">共享 (family)</option><option value="whisper">仅该机器人 (whisper)</option></select>
            <input id="memText" placeholder="输入新增记忆内容..." style="min-width:260px;flex:1" onkeydown="if(event.key==='Enter')addMem()"/>
            <button onclick="addMem()">写入记忆</button>
          </div>
          <div class="tbl-wrap">
            <table><thead><tr><th>ID</th><th>作用域</th><th>机器人</th><th>可见级</th><th>内容</th><th>操作</th></tr></thead><tbody id="mems"></tbody></table>
          </div>
        </div>
      </section>

      <section class="view" id="view-plugins">
        <div class="card card-pad">
          <div class="card-head"><h2 class="card-title">可选功能插件清单</h2></div>
          <p class="muted" style="margin-top:0">核心可零插件独立运行；如需五子棋、AI 翻唱、语音、梗百科、表情包库或社交联动，可通过 <code>npx qq-agent-hub plugin enable &lt;id&gt;</code> 启用。</p>
          <div class="tbl-wrap">
            <table><thead><tr><th>插件 ID</th><th>包名</th><th>安装状态</th><th>启用状态</th><th>说明</th></tr></thead><tbody id="pluginRows"></tbody></table>
          </div>
        </div>
      </section>

      <!-- Plugin-specific interactive panels rendered on demand when enabled -->
      <section class="view" id="view-salon">
        <div class="card card-pad">
          <div class="card-head">
            <h2 class="card-title">机器人真实 QQ 互动 <span id="salonState" class="badge">待机</span></h2>
            <button class="sec sm" onclick="refreshTopo()">刷新拓扑</button>
          </div>
          <div id="topoBox" style="background:var(--card-sub);border-radius:var(--r-inner);padding:14px;margin-bottom:14px">加载中...</div>
          <div class="row">
            <select id="salonTarget"><option value="auto|">自动选择</option></select>
            <select id="salonInit"><option value="">随机先开口</option></select>
            <input id="salonTopic" placeholder="可选：指定话题..." style="min-width:220px;flex:1" onkeydown="if(event.key==='Enter')triggerSalon()"/>
            <button onclick="triggerSalon()">发起互动</button>
          </div>
          <div id="salonList"></div>
        </div>
      </section>

      <section class="view" id="view-social">
        <div class="card card-pad">
          <div class="card-head"><h2 class="card-title">好友与加群审批</h2></div>
          <div class="row">
            <select id="socPolicy" onchange="setSocPolicy()">
              <option value="trusted_auto">熟人自动通过（陌生人待审）</option>
              <option value="ask_all">全部手动审批</option>
              <option value="all_auto">全部自动通过</option>
            </select>
            <button class="sec sm" onclick="pollDoubt()">扫描过滤箱申请</button>
          </div>
          <div class="tbl-wrap">
            <table><thead><tr><th>编号</th><th>机器人</th><th>类型</th><th>申请人</th><th>群</th><th>留言</th><th>状态</th><th>操作</th></tr></thead><tbody id="socRows"></tbody></table>
          </div>
        </div>
      </section>

      <section class="view" id="view-radar">
        <div class="card card-pad">
          <div class="card-head"><h2 class="card-title">外部 AI 识别雷达</h2></div>
          <div class="tbl-wrap">
            <table><thead><tr><th>成员 / 尾号</th><th>AI 概率</th><th>状态</th><th>命中特征</th><th>操作</th></tr></thead><tbody id="aiRows"></tbody></table>
          </div>
        </div>
      </section>

      <section class="view" id="view-wiki">
        <div class="card card-pad">
          <div class="card-head"><h2 class="card-title">离线梗百科 <span class="badge"><span id="wikiCnt">0</span> 条</span></h2></div>
          <div class="row">
            <div class="search-wrap" style="flex:1;min-width:220px">
              <svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input id="wikiQ" placeholder="搜梗名、别名或标签..." style="width:100%" onkeydown="if(event.key==='Enter')searchWiki()"/>
            </div>
            <button onclick="searchWiki()">查询梗</button>
            <button class="sec" onclick="syncWiki()">增量同步</button>
          </div>
          <div id="wikiRes" class="salon-box" style="white-space:pre-wrap;margin-bottom:0"></div>
        </div>
        <div class="card card-pad">
          <div class="card-head"><h2 class="card-title">表情包图库抽样</h2></div>
          <div id="stickers" class="stickers"></div>
        </div>
      </section>

      <section class="view" id="view-sing">
        <div class="card card-pad">
          <div class="card-head"><h2 class="card-title">AI 翻唱队列与状态</h2></div>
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
  overview:['总览看板','实时查看所有机器人的连接状态、私聊策略、群策略与已启用插件'],
  private:['私聊控制','按好友或单只机器人精细控制私聊回复、权限等级、主动私聊与闭嘴静音'],
  groups:['群聊策略','按群切换自由聊天或仅 @、AI 友好共聊与默认传话群'],
  memory:['共享记忆','按作用域与机器人筛选或增删共享记忆'],
  plugins:['插件管理','查看核心与可选插件的安装及启用状态']
};
const TIER_ZH={default:'跟随默认',chat_only:'仅纯聊',media_only:'多媒体与记忆',owner_full:'全权限'};
const PLUGIN_ICONS={
  salon:'<svg class="ico" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  social:'<svg class="ico" viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>',
  radar:'<svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/></svg>',
  wiki:'<svg class="ico" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>',
  sing:'<svg class="ico" viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  default:'<svg class="ico" viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4"/><circle cx="12" cy="12" r="3"/></svg>'
};
let ACTIVE_NAV_IDS=new Set(Object.keys(TAB_META));
let memTimer=null, toastTimer=null;
let privateData={strangerDefault:'ignore',bots:[],items:[]}, expandedPrivateUins={}, privFilterVal='all';

function esc(s){return String(s??'').replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function showToast(msg){var b=document.getElementById('toastBox');b.textContent=msg;b.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(function(){b.classList.remove('show');},2500);}
function syncThemeLabel(){var el=document.getElementById('themeText');if(el)el.textContent=document.documentElement.classList.contains('dark')?'浅色':'深色';}
function toggleTheme(){var d=document.documentElement.classList.toggle('dark');try{localStorage.setItem('qq_hub_theme',d?'dark':'light');}catch(e){}syncThemeLabel();}
syncThemeLabel();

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
    const svg=PLUGIN_ICONS[n.id]||PLUGIN_ICONS.default;
    btn.innerHTML='<span class="nav-left">'+svg+esc(n.label||n.id)+'</span>';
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
  var freeCnt=items.filter(function(g){return g.mode==='free';}).length;
  var aiCnt=items.filter(function(g){return g.aiFriendly;}).length;
  document.getElementById('overviewGroups').textContent=items.length
    ? ('已接入 '+items.length+' 个群 · '+freeCnt+' 个自由聊天 · '+aiCnt+' 个开启 AI 共聊')
    : '暂未检测到 QQ 群';

  document.getElementById('groupsRows').innerHTML=items.length?items.map(function(g){
    var isFree=g.mode==='free', nextMode=isFree?'at':'free';
    var badges=[isFree?'<span class="badge ok">自由聊天</span>':'<span class="badge">仅 @ 回复</span>'];
    if(g.defaultRelay)badges.push('<span class="badge warn">默认传话群</span>');
    if(g.aiFriendly)badges.push('<span class="badge pri">AI 共聊</span>');
    return '<div class="list-row"><div class="row-main"><div class="row-title">'+esc(g.groupName)+' '+badges.join(' ')+'</div>'+
      '<div class="row-sub"><code>'+esc(g.groupId)+'</code> · '+(g.memberCount||'-')+' 人 · 在线：'+esc((g.botNames||[]).join('、')||'-')+'</div></div>'+
      '<div class="grp-ctrls"><button class="sm '+(isFree?'okbtn':'soft')+'" data-gact="mode" data-gid="'+esc(g.groupId)+'" data-val="'+nextMode+'">'+(isFree?'切为仅 @':'开启自由聊')+'</button>'+
      '<div class="ctrl-cell"><span>AI 共聊</span><button class="sw '+(g.aiFriendly?'on':'')+'" data-gact="aiFriendly" data-gid="'+esc(g.groupId)+'" data-val="'+(!g.aiFriendly)+'"></button></div>'+
      '<div class="ctrl-cell"><span>默认传话</span><button class="sw '+(g.defaultRelay?'on':'')+'" data-gact="defaultRelay" data-gid="'+esc(g.groupId)+'" data-val="'+(!g.defaultRelay)+'"></button></div>'+
      '<div class="ctrl-cell"><span>群互动</span><button class="sw '+(g.salonEnabled?'on':'')+'" data-gact="salonEnabled" data-gid="'+esc(g.groupId)+'" data-val="'+(!g.salonEnabled)+'"></button></div></div></div>';
  }).join(''):'<div class="list-row"><div class="muted">暂无可用群信息</div></div>';
}
async function loadGroups(refresh){const d=await (await fetch('/api/groups'+(refresh?'?refresh=1':''))).json();renderGroups(d.items||[]);}
async function refreshGroups(){await loadGroups(true);showToast('群列表已刷新');}
document.getElementById('groupsRows').addEventListener('click',async function(e){
  var b=e.target.closest('[data-gact]');if(!b)return;
  var body={groupId:b.dataset.gid};body[b.dataset.gact]=b.dataset.gact==='mode'?b.dataset.val:(b.dataset.val==='true');
  var r=await (await fetch('/api/groups',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).json();
  if(r.items)renderGroups(r.items);showToast('群设置已更新');
});

function renderPrivate(){
  var activeEl=document.activeElement;
  if(activeEl&&activeEl.hasAttribute&&activeEl.hasAttribute('data-pnote-input'))return;
  var data=privateData||{strangerDefault:'ignore',items:[]};
  var items=data.items||[];
  document.getElementById('privateCnt').textContent=items.length;
  var mode=data.strangerDefault||'ignore';
  document.querySelectorAll('#privStrangerSeg .seg-opt').forEach(function(b){b.classList.toggle('active',b.dataset.stranger===mode);});

  var customCnt=items.filter(function(x){return x.hasCustomRule;}).length;
  var blockedCnt=items.filter(function(x){return x.summary&&x.summary.reply==='off';}).length;
  var mutedCnt=items.filter(function(x){return x.anyMuted;}).length;
  document.getElementById('overviewPrivate').textContent='陌生人默认：'+(mode==='chat_only'?'仅纯聊回复':'完全不理')+' · 共 '+items.length+' 位对象 · '+customCnt+' 位自定义规则'+(blockedCnt?' · '+blockedCnt+' 位已屏蔽':'')+(mutedCnt?' · '+mutedCnt+' 位闭嘴中':'');

  var q=(document.getElementById('privSearch')?document.getElementById('privSearch').value:'').trim().toLowerCase();
  var flt=privFilterVal||'all';
  var shown=items.filter(function(u){
    if(q&&!(String(u.displayName||'').toLowerCase().includes(q)||String(u.qqNick||'').toLowerCase().includes(q)||String(u.uin||'').includes(q)))return false;
    if(flt==='custom'&&!u.hasCustomRule)return false;
    if(flt==='blocked'&&!(u.summary&&u.summary.reply!=='on'))return false;
    if(flt==='muted'&&!u.anyMuted)return false;
    if(flt==='friends'&&!(u.friendBotIds&&u.friendBotIds.length))return false;
    return true;
  });
  document.getElementById('privShownCount').textContent=shown.length+' / '+items.length+' 位对象';

  document.getElementById('privateRows').innerHTML=shown.length?shown.map(function(u){
    var isExp=Boolean(expandedPrivateUins[u.uin]);
    var tags=[];
    if(u.isOwner)tags.push('<span class="badge pri">主人 · 防误锁</span>');
    else if(u.isFamily)tags.push('<span class="badge ok">成员</span>');
    if(u.hasCustomRule)tags.push('<span class="badge warn">已自定义</span>');
    if(u.summary.reply==='mixed')tags.push('<span class="badge warn">按机器人分设</span>');
    else if(u.summary.reply==='off')tags.push('<span class="badge danger">已屏蔽</span>');
    if(u.anyMuted)tags.push('<span class="badge danger">闭嘴中</span>');

    var avCls=u.summary.reply==='off'?'blk':(u.isFamily?'fam':'');
    var ch=String(u.displayName||u.uin||'?').trim().slice(0,1);
    var repCls=u.summary.reply==='on'?'on':(u.summary.reply==='mixed'?'mixed':'');
    var nextRep=u.summary.reply==='on'?'false':'true';
    var proCls=u.summary.proactive==='on'?'on':(u.summary.proactive==='mixed'?'mixed':'');
    var nextPro=u.summary.proactive==='on'?'false':'true';
    var tierOpts=['default','chat_only','media_only','owner_full'].map(function(t){return '<option value="'+t+'"'+(u.rule.tier===t?' selected':'')+'>'+TIER_ZH[t]+'</option>';}).join('');

    var headHtml='<div class="friend-head"><div class="friend-who"><div class="friend-av '+avCls+'">'+esc(ch)+'</div><div style="min-width:0"><div class="row-title">'+esc(u.displayName)+' '+tags.join(' ')+'</div>'+
      '<div class="row-sub"><code>'+esc(u.uin)+'</code>'+(u.friendBotNames&&u.friendBotNames.length?(' · 好友：'+esc(u.friendBotNames.join('、'))):' · 非好友/手动')+'</div></div></div>'+
      '<div class="friend-ctrls"><div class="ctrl-cell"><span>回复</span><button class="sw '+repCls+'" '+(u.isOwner?'disabled title="主人受防误锁保护"':'title="全员私聊回复开关"')+' data-pact="reply" data-uin="'+esc(u.uin)+'" data-val="'+nextRep+'"></button></div>'+
      (u.isOwner?'<span class="badge pri">全权限锁定</span>':'<select data-pselect="tier" data-uin="'+esc(u.uin)+'">'+tierOpts+'</select>')+
      '<div class="ctrl-cell"><span>主动</span><button class="sw '+proCls+'" data-pact="proactive" data-uin="'+esc(u.uin)+'" data-val="'+nextPro+'"></button><span class="mono">今发 '+u.sentTodayTotal+'</span></div>'+
      (u.anyMuted?'<button class="okbtn sm" data-pact="unmute" data-uin="'+esc(u.uin)+'">全部唤醒</button>':'<button class="sec sm" data-pact="mute60" data-uin="'+esc(u.uin)+'">闭嘴 1h</button>')+
      '<button class="sec sm" data-pact="reset_proactive" data-uin="'+esc(u.uin)+'">重置冷却</button>'+
      '<button class="sec sm" data-pact="reset_session" data-uin="'+esc(u.uin)+'">重置会话</button>'+
      '<button class="sm '+(isExp?'soft':'sec')+'" data-pact="expand" data-uin="'+esc(u.uin)+'">'+(isExp?'收起细控':'按机器人细控')+'</button>'+
      (u.hasCustomRule?'<button class="red sm" data-pact="remove_rule" data-uin="'+esc(u.uin)+'">恢复默认</button>':'')+'</div></div>';
    if(!isExp)return '<div class="friend-block">'+headHtml+'</div>';

    var cards=(u.bots||[]).map(function(b){
      var ovRep=b.override.reply===true?'true':(b.override.reply===false?'false':'null');
      var ovPro=b.override.proactive===true?'true':(b.override.proactive===false?'false':'null');
      var ovTier=b.override.tier||'default';
      var stBadges=[b.connected?'<span class="badge ok">在线</span>':'<span class="badge danger">离线</span>'];
      if(b.isFriend)stBadges.push('<span class="badge">好友</span>');
      if(b.muted)stBadges.push('<span class="badge danger">闭嘴剩 '+b.muteLeftMin+'m</span>');
      if(b.proactivePaused)stBadges.push('<span class="badge warn">暂停主动 '+b.pauseLeftMin+'m</span>');
      return '<div class="priv-bot-card"><div class="priv-bot-head"><b>'+esc(b.displayName)+' <span class="mono">'+esc(b.botId)+'</span></b><div style="display:flex;gap:4px;flex-wrap:wrap">'+stBadges.join('')+'</div></div>'+
        '<div class="priv-bot-row"><span>私聊回复（现：'+(b.effectiveReply?'允许':'屏蔽')+'）</span>'+(u.isOwner?'<span class="badge pri">受保护</span>':'<select data-pbselect="reply" data-uin="'+esc(u.uin)+'" data-bot="'+esc(b.botId)+'"><option value="null"'+(ovRep==='null'?' selected':'')+'>跟随全员</option><option value="true"'+(ovRep==='true'?' selected':'')+'>强制允许</option><option value="false"'+(ovRep==='false'?' selected':'')+'>强制屏蔽</option></select>')+'</div>'+
        '<div class="priv-bot-row"><span>权限（现：'+(TIER_ZH[b.effectiveTier]||b.effectiveTier)+'）</span>'+(u.isOwner?'<span class="badge pri">全权限</span>':'<select data-pbselect="tier" data-uin="'+esc(u.uin)+'" data-bot="'+esc(b.botId)+'"><option value="default"'+(ovTier==='default'?' selected':'')+'>跟随全员</option><option value="chat_only"'+(ovTier==='chat_only'?' selected':'')+'>仅纯聊</option><option value="media_only"'+(ovTier==='media_only'?' selected':'')+'>多媒体与记忆</option><option value="owner_full"'+(ovTier==='owner_full'?' selected':'')+'>全权限</option></select>')+'</div>'+
        '<div class="priv-bot-row"><span>主动私聊（现：'+(b.effectiveProactive?'开启':'关闭')+'）</span><select data-pbselect="proactive" data-uin="'+esc(u.uin)+'" data-bot="'+esc(b.botId)+'"><option value="null"'+(ovPro==='null'?' selected':'')+'>跟随全员</option><option value="true"'+(ovPro==='true'?' selected':'')+'>开启主动</option><option value="false"'+(ovPro==='false'?' selected':'')+'>关闭主动</option></select></div>'+
        '<div class="muted">今日主动 '+b.sentToday+' 次 · 连续 PASS '+b.passStreak+' · 未回 '+b.unanswered+(b.hasSession?' · 已有会话':' · 暂无会话')+'</div>'+
        '<div style="display:flex;gap:6px;flex-wrap:wrap">'+(b.muted?'<button class="okbtn sm" data-pbact="unmute" data-uin="'+esc(u.uin)+'" data-bot="'+esc(b.botId)+'">唤醒</button>':'<button class="sec sm" data-pbact="mute60" data-uin="'+esc(u.uin)+'" data-bot="'+esc(b.botId)+'">闭嘴 1h</button><button class="sec sm" data-pbact="mute720" data-uin="'+esc(u.uin)+'" data-bot="'+esc(b.botId)+'">闭嘴 12h</button>')+
        '<button class="soft sm" data-pbact="reset_proactive" data-uin="'+esc(u.uin)+'" data-bot="'+esc(b.botId)+'">重置冷却</button><button class="sec sm" data-pbact="reset_session" data-uin="'+esc(u.uin)+'" data-bot="'+esc(b.botId)+'">重置会话</button></div></div>';
    }).join('');
    return '<div class="friend-block">'+headHtml+'<div class="priv-sub"><div class="row" style="margin-bottom:4px;justify-content:space-between"><div><b>'+esc(u.displayName)+'</b>（<code>'+esc(u.uin)+'</code>）各机器人独立细控</div><div style="display:flex;gap:6px;align-items:center"><input style="width:165px;padding:5.5px 10px;font-size:12px" placeholder="修改备注名..." value="'+esc(u.note||'')+'" data-pnote-input="'+esc(u.uin)+'"/><button class="sec sm" data-pact="save_note" data-uin="'+esc(u.uin)+'">保存备注</button></div></div><div class="priv-bot-grid">'+cards+'</div></div></div>';
  }).join(''):'<div class="list-row"><div class="muted">暂无匹配的私聊对象，可在上方手动添加 QQ 号</div></div>';
}
async function loadPrivate(refresh){privateData=await (await fetch('/api/private'+(refresh?'?refresh=1':''))).json();renderPrivate();}
async function refreshPrivate(){await loadPrivate(true);showToast('QQ 好友列表已刷新');}
async function postPrivate(payload, okMsg){
  var r=await (await fetch('/api/private',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})).json();
  if(r.items){privateData=r;renderPrivate();}
  showToast(r.warning||(r.ok?(okMsg||'私聊配置已更新'):('操作失败：'+(r.error||'未知错误'))));
  return r;
}
document.getElementById('privStrangerSeg').addEventListener('click',function(e){
  var b=e.target.closest('[data-stranger]');if(!b)return;
  postPrivate({action:'set_stranger_default',strangerDefault:b.dataset.stranger},'陌生人默认策略已更新');
});
document.getElementById('privFilterSeg').addEventListener('click',function(e){
  var b=e.target.closest('[data-pfilter]');if(!b)return;
  privFilterVal=b.dataset.pfilter||'all';
  document.querySelectorAll('#privFilterSeg .seg-opt').forEach(function(x){x.classList.toggle('active',x===b);});
  renderPrivate();
});
async function addPrivateUser(){
  var uin=document.getElementById('privAddUin').value.trim(), note=document.getElementById('privAddNote').value.trim();
  var rRaw=document.getElementById('privAddReply').value, tier=document.getElementById('privAddTier').value;
  if(!uin){showToast('请输入目标 QQ 号');return;}
  var reply=rRaw==='true'?true:(rRaw==='false'?false:null);
  var res=await postPrivate({action:'add_user',uin:uin,note:note,reply:reply,tier:tier},'已加入私聊管控列表');
  if(res.ok){document.getElementById('privAddUin').value='';document.getElementById('privAddNote').value='';expandedPrivateUins[uin]=true;renderPrivate();}
}
document.getElementById('privateRows').addEventListener('click',function(e){
  var b=e.target.closest('[data-pact]');
  if(b){
    var act=b.dataset.pact, uin=b.dataset.uin, val=b.dataset.val;
    if(act==='expand'){expandedPrivateUins[uin]=!expandedPrivateUins[uin];renderPrivate();return;}
    if(act==='reply')postPrivate({action:'set_user',uin:uin,reply:val==='true',clearBotOverrides:true},val==='true'?'已允许全员回复':'已屏蔽全员回复');
    else if(act==='proactive')postPrivate({action:'set_user',uin:uin,proactive:val==='true',clearBotOverrides:true},val==='true'?'已开启全员主动私聊':'已关闭全员主动私聊');
    else if(act==='mute60')postPrivate({action:'mute',uin:uin,minutes:60},'已全员闭嘴 1 小时');
    else if(act==='unmute')postPrivate({action:'mute',uin:uin,minutes:0},'已全部唤醒');
    else if(act==='reset_proactive')postPrivate({action:'reset_proactive',uin:uin},'已重置主动冷却');
    else if(act==='reset_session')postPrivate({action:'reset_session',uin:uin},'已重置全员该私聊会话');
    else if(act==='remove_rule')postPrivate({action:'remove_rule',uin:uin},'已恢复默认规则');
    else if(act==='save_note'){var inp=document.querySelector('[data-pnote-input="'+uin+'"]');var nv=inp?inp.value:'';if(inp)inp.blur();postPrivate({action:'set_user',uin:uin,note:nv},'备注已保存');}
    return;
  }
  var pb=e.target.closest('[data-pbact]');
  if(pb){
    var pAct=pb.dataset.pbact, pUin=pb.dataset.uin, pBot=pb.dataset.bot;
    if(pAct==='mute60')postPrivate({action:'mute',uin:pUin,botId:pBot,minutes:60},'已闭嘴 1 小时');
    else if(pAct==='mute720')postPrivate({action:'mute',uin:pUin,botId:pBot,minutes:720},'已闭嘴 12 小时');
    else if(pAct==='unmute')postPrivate({action:'mute',uin:pUin,botId:pBot,minutes:0},'已唤醒');
    else if(pAct==='reset_proactive')postPrivate({action:'reset_proactive',uin:pUin,botId:pBot},'已重置主动冷却');
    else if(pAct==='reset_session')postPrivate({action:'reset_session',uin:pUin,botId:pBot},'已重置该会话');
  }
});
document.getElementById('privateRows').addEventListener('change',function(e){
  var sel=e.target.closest('[data-pselect]');
  if(sel){postPrivate({action:'set_user',uin:sel.dataset.uin,tier:sel.value,clearBotOverrides:true},'权限等级已更新');return;}
  var bsel=e.target.closest('[data-pbselect]');
  if(bsel){
    var field=bsel.dataset.pbselect, uin=bsel.dataset.uin, botId=bsel.dataset.bot, v=bsel.value;
    var payload={action:'set_user',uin:uin,botId:botId};
    if(field==='tier')payload.tier=v;
    else payload[field]=v==='true'?true:(v==='false'?false:null);
    postPrivate(payload,(BOT_NAMES[botId]||botId)+' 独立私聊规则已更新');
  }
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
    return '<tr><td>'+m.id+'</td><td><span class="badge">'+esc(m.scopeLabel||m.scope)+'</span></td><td>'+esc(BOT_NAMES[m.bot_id]||m.bot_id)+'</td><td>'+esc(m.visibility==='family'?'共享':'私密')+'</td><td><div class="mem-txt">'+esc(m.text)+'</div></td><td><button class="red sm" data-delmem="'+m.id+'">删除</button></td></tr>';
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
        return '<tr><td>#'+r.id+'</td><td>'+esc(r.bot_name)+'</td><td>'+esc(r.req_kind)+'</td><td>'+esc(r.user_nick)+' <code>'+esc(r.user_id)+'</code></td><td>'+esc(r.group_name||r.group_id||'-')+'</td><td>'+esc(r.comment||'-')+'</td><td>'+esc(r.status)+'</td><td>'+act+'</td></tr>';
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
    const rw=await fetch('/api/memewiki?q=');if(rw.ok){const wk=await rw.json();document.getElementById('wikiCnt').textContent=wk.count||0;if(!document.getElementById('wikiQ').value.trim())document.getElementById('wikiRes').textContent=(wk.items||[]).map(function(x){return '【'+x.title+'】'+(x.usage||x.summary||'');}).join(String.fromCharCode(10,10));}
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
async function searchWiki(){const q=document.getElementById('wikiQ').value.trim();const d=await (await fetch('/api/memewiki?q='+encodeURIComponent(q))).json();document.getElementById('wikiRes').textContent=(d.items||[]).map(function(x){return '【'+x.title+'】'+(x.usage||x.summary||'');}).join(String.fromCharCode(10,10))||'未查到相关梗';}
async function syncWiki(){const r=await (await fetch('/api/memewiki/sync',{method:'POST'})).json();document.getElementById('wikiRes').textContent=r.started?'已在后台增量同步...':(r.reason||'同步未启动');}

async function load(manual){
  try{
    await syncMeta();
    const st=await (await fetch('/api/status')).json();
    const bots=st.bots||[];
    const onCnt=bots.filter(function(b){return b.connected;}).length;
    document.getElementById('onlineSummary').textContent=onCnt+'/'+bots.length+' 在线';
    document.getElementById('onlineDot').style.color=onCnt===bots.length&&bots.length?'var(--ok)':(onCnt>0?'var(--warn)':'var(--danger)');
    document.getElementById('bots').innerHTML=bots.map(function(b,idx){
      var badge=b.connected?'<span class="badge ok"><span class="dot"></span>在线</span>':'<span class="badge danger"><span class="dot"></span>离线</span>';
      var ch=String(b.displayName||b.id||'?').trim().slice(0,1);
      return '<div class="bot-card"><div class="bot-top"><div class="bot-id"><div class="avatar av-'+(idx%4)+'">'+esc(ch)+'</div><div style="min-width:0"><div class="bot-name">'+esc(b.displayName)+' <span class="mono">'+esc(b.id)+'</span></div><div class="bot-meta">'+esc(b.engine||'-')+' · '+esc(b.model||'-')+'</div></div></div>'+badge+'</div>'+
        '<div class="bot-foot"><span>QQ <code>'+esc(b.selfId||'-')+'</code> · 会话 '+b.sessions+'</span><button class="sec sm" data-reconn="'+esc(b.id)+'">重连</button></div></div>';
    }).join('')||'<div class="card card-pad muted">未配置启用中的机器人</div>';
    await Promise.all([loadGroups(false), loadPrivate(false), loadMem(), loadOptionalPanels()]);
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
