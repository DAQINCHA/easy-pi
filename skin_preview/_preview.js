/* Easy-Pi 静态皮肤预览共享骨架脚本（兼容 file:// 直接双击打开，不连会话） */
(function () {
  var title = document.body.getAttribute("data-skin-title") || "Easy-Pi";
  var ico = function (n) { return '<svg class="ico"><use href="#i-' + n + '"/></svg>'; };
  var row = function (t, m, active) {
    return '<div class="session-wrap"><button class="session-item' + (active ? " active" : "") + '" type="button" title="静态预览，不会切换会话"><span class="row"><span class="t">' + t + '</span></span><span class="m">' + m + '</span></button>' +
      '<button class="session-action pin" type="button" title="置顶会话（示意）" aria-label="置顶会话">' + ico("pin") + '</button>' +
      '<button class="session-action archive" type="button" title="归档会话（示意）" aria-label="归档会话">' + ico("archive") + '</button>' +
      '<button class="session-action more" type="button" title="会话操作（示意）" aria-label="会话操作">' + ico("dots") + '</button></div>';
  };
  var userFoot = '<div class="msg-foot">' +
    '<button class="action" type="button" data-act="copy-user" title="复制（示意）">' + ico("copy") + '复制</button>' +
    '<button class="action" type="button" data-act="edit-user" title="编辑（示意）">' + ico("edit") + '编辑</button>' +
    '<button class="action" type="button" data-act="branch-user" title="创建分支（示意）">' + ico("right") + '创建分支</button></div>';

  document.body.innerHTML =
    '<div class="preview-banner"><span>' + title + ' · 静态预览 · 示例内容</span><button type="button" class="mode-toggle" id="modeToggle">切到暗色</button></div>' +
    '<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>' +
    '<symbol id="i-newchat" viewBox="0 0 24 24"><path d="M4.69 19.4 5.97 16.29A7.4 7.4 0 1 1 7.8 18.09Z"/><path d="M12 9v6M9 12h6"/></symbol>' +
    '<symbol id="i-send" viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></symbol>' +
    '<symbol id="i-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></symbol>' +
    '<symbol id="i-sidebar" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></symbol>' +
    '<symbol id="i-copy" viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></symbol>' +
    '<symbol id="i-check" viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></symbol>' +
    '<symbol id="i-file" viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5z"/><path d="M14 3v5h5"/></symbol>' +
    '<symbol id="i-edit" viewBox="0 0 24 24"><path d="M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></symbol>' +
    '<symbol id="i-paperclip" viewBox="0 0 24 24"><path d="M8 12.5l7.5-7.5a3.2 3.2 0 114.5 4.5L9.8 19.7a4.5 4.5 0 01-6.4-6.4L14 2.7"/></symbol>' +
    '<symbol id="i-dots" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/></symbol>' +
    '<symbol id="i-spark" viewBox="0 0 24 24"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/></symbol>' +
    '<symbol id="i-bolt" viewBox="0 0 24 24"><path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z"/></symbol>' +
    '<symbol id="i-folder" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></symbol>' +
    '<symbol id="i-archive" viewBox="0 0 24 24"><path d="M4 8h16v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8z"/><path d="M3 3h18v5H3z"/><path d="M10 13h4"/></symbol>' +
    '<symbol id="i-pin" viewBox="0 0 24 24"><path d="M12 17v5"/><path d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.3V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.7a2 2 0 0 0-1.1-1.8l-1.8-.9a2 2 0 0 1-1.1-1.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></symbol>' +
    '<symbol id="i-down" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></symbol>' +
    '<symbol id="i-right" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></symbol>' +
    '<symbol id="i-bell" viewBox="0 0 24 24"><path d="M6 9a6 6 0 0 1 12 0v4.5l1.8 2.7a.8.8 0 0 1-.7 1.3H4.9a.8.8 0 0 1-.7-1.3L6 13.5V9z"/><path d="M9.5 18.5a2.5 2.5 0 0 0 5 0"/></symbol>' +
    '<symbol id="i-refresh" viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></symbol>' +
    '</defs></svg>' +
    '<div class="app" id="app"><input class="nav-check" type="checkbox" id="menuBtn">' +
    '<aside class="sidebar" id="sidebar">' +
    '<div class="sidebar-head"><div class="brand" id="brandHome"><span class="brand-mark" aria-hidden="true">π</span><span class="brand-name">Easy-Pi</span></div><span class="brand-version" id="brandVersion">Pi</span></div>' +
    '<button class="new-chat" id="newChatBtn" type="button">' + ico("newchat") + '<span>新对话</span></button>' +
    '<div class="search">' + ico("search") + '<input id="sessionSearch" type="text" placeholder="搜索标题或对话" autocomplete="off" spellcheck="false"></div>' +
    '<div class="session-scroll" id="sessionList">' + row("整理旅行计划", "今天", true) + row("周报草稿", "昨天", false) + row("晚餐灵感", "前天", false) + '</div>' +
    '<div class="sidebar-foot"><button class="workspace" id="workspaceChip" type="button"><span class="ws-icon">' + ico("folder") + '</span><span class="ws-text"><span class="ws-name" id="workspaceName">出行示例</span><span class="ws-sub">工作区</span></span><svg class="ws-caret ico"><use href="#i-down"/></svg></button></div></aside>' +
    '<main class="main">' +
    '<header class="topbar"><label class="icon-btn nav-toggle" for="menuBtn" title="打开或收起侧栏">' + ico("sidebar") + '</label><div class="topbar-title"><span class="title-text" id="sessionTitle">整理旅行计划</span></div><div class="topbar-right"><button class="icon-btn" id="notifyBtn" type="button" title="完成时通知（示意）">' + ico("bell") + '</button></div></header>' +
    '<div class="thread" id="thread"><div class="thread-inner"><div class="messages" id="messages">' +
    '<div class="msg user" data-turn="0"><div class="bubble">这周末想去郊外住一晚，先帮我想想要准备哪些东西。</div><div class="msg-meta">今天 10:21</div>' + userFoot + '</div>' +
    '<div class="msg assistant" data-turn="0"><div class="body"><div class="markdown"><p>可以先按「路上要用的」和「住一晚要用的」分开想。确认行程之后，我再帮你整理成一份完整清单。</p></div>' +
    '<div class="msg-foot"><button class="action" type="button" data-act="copy-bot">' + ico("copy") + '复制</button><button class="action" type="button" data-act="retry-bot">' + ico("refresh") + '重新生成</button></div></div></div>' +
    '<div class="msg user" data-turn="1"><div class="bubble">帮我整理一份周末出行清单。</div><div class="msg-meta">今天 10:42</div>' + userFoot + '</div>' +
    '<div class="msg assistant" data-turn="1"><div class="body">' +
    '<details class="proc open"><summary class="proc-head"><span class="proc-ico ok">' + ico("check") + '</span><span class="proc-title">2 个步骤</span><span class="proc-state ok">已完成</span></summary><div class="proc-body">' +
    '<details class="tool"><summary class="tool-head"><span class="tool-ico">' + ico("file") + '</span><span class="tool-title">读取</span><span class="tool-arg">行程草稿.txt</span><span class="tool-status"><span class="ok">' + ico("check") + '</span></span></summary><div class="tool-body">已读取行程草稿中的入住时间和随身物品备注。这是静态示例，没有真实文件。</div></details>' +
    '<details class="tool"><summary class="tool-head"><span class="tool-ico">' + ico("file") + '</span><span class="tool-title">写入</span><span class="tool-arg">出行清单.md</span><span class="tool-status"><span class="ok">' + ico("check") + '</span></span></summary><div class="tool-body">已把清单整理成出行清单.md。这是静态示例，不会写入工作区。</div></details></div></details>' +
    '<div class="markdown"><p>清单已整理，包含行程与随身物品。</p><ul><li>路上：身份证、充电器、雨衣、常备药、少量现金</li><li>住宿：换洗衣物、洗漱用品、拖鞋、充电宝</li><li>行程：周六下午出发，周日傍晚返回</li></ul></div>' +
    '<div class="result-card">' + ico("file") + '<div class="file-meta"><div class="result-name">出行清单.md</div><div class="result-info">已完成 · 2.4 KB · 示例成果</div></div><button class="icon-btn" type="button" title="下载（示意）">' + ico("down") + '</button></div>' +
    '<div class="msg-foot"><button class="action" type="button" data-act="copy-bot">' + ico("copy") + '复制</button><button class="action" type="button" data-act="retry-bot">' + ico("refresh") + '重新生成</button><button class="action" type="button" data-act="clone-bot">' + ico("right") + '创建分支</button></div></div></div>' +
    '<div class="turn-status">' + ico("check") + ' 已完成</div>' +
    '<details class="turn-summary"><summary class="turn-pill"><span>1 个文件已更改</span><span class="turn-chev">' + ico("down") + '</span></summary><div class="turn-card"><div class="turn-list"><div class="turn-file"><button class="turn-file-btn" type="button"><span class="turn-file-name">出行清单.md</span><span class="turn-file-dir">出行示例</span></button></div></div></div></details>' +
    '</div></div></div>' +
    '<div class="composer-shell"><div class="composer" id="composer"><div class="attach-row" id="attachRow"><span class="attach-chip">附件示意 · 不会上传</span></div>' +
    '<textarea id="input" rows="2" placeholder="给 pi 发消息（静态预览，可输入但不会发送）" autocomplete="off"></textarea>' +
    '<div class="composer-bar"><div class="composer-left"><button class="chip" id="modelChip" type="button">' + ico("spark") + '<span>示例模型</span></button><button class="chip" id="thinkChip" type="button">' + ico("bolt") + '<span>思考</span></button></div>' +
    '<div class="composer-right"><button class="icon-btn" id="attachBtn" type="button">' + ico("paperclip") + '</button><button class="send" id="sendBtn" type="button">' + ico("send") + '</button></div></div></div>' +
    '<div class="composer-hint"><span>静态预览 · 示例内容 · 按钮仅作示意，不会发送</span><span class="hint-right">未连接会话或模型</span></div></div></main></div>';

  var root = document.documentElement, btn = document.getElementById("modeToggle");
  function setMode(mode) { root.dataset.mode = mode; btn.textContent = mode === "dark" ? "切到明色" : "切到暗色"; }
  setMode("light");
  btn.addEventListener("click", function () { setMode(root.dataset.mode === "dark" ? "light" : "dark"); });
})();
