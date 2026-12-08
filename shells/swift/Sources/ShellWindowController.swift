import AppKit
import WebKit

/// 一个窗口 + 一个 WKWebView + 一块「正在连接 / 失败」遮罩。
///
/// 支持连本机 `127.0.0.1` 或任意局域网 / Tailscale 远程设备：
/// - 顶栏右侧注入一个轻量设备切换徽章，点击后弹出原生设备菜单
/// - 网页里 `<a download>` 的下载（导出会话、下载文件）走 WKDownload，
///   存到「下载」文件夹并在访达里选中
/// - WKUIDelegate 是给 `<input type=file>` 用的：网页点附件回形针时，
///   WebKit 会来要一个文件选择面板，不给就什么反应都没有
final class ShellWindowController: NSObject, NSWindowDelegate, WKNavigationDelegate, WKDownloadDelegate, WKUIDelegate {
    let windowId = UUID().uuidString
    let window: NSWindow
    private(set) var webView: WKWebView!
    private(set) var host: HostProfile

    var onRetry: ((ShellWindowController) -> Void)?
    var onRequestHostMenu: ((ShellWindowController) -> NSMenu)?
    var onBecomeKey: ((ShellWindowController) -> Void)?
    var onClose: ((ShellWindowController) -> Void)?

    private let overlay = NSView()
    private let statusLabel = NSTextField(wrappingLabelWithString: "正在启动 pi 服务…")
    private let spinner = NSProgressIndicator()
    private let retryButton = NSButton(title: "重试", target: nil, action: nil)
    private let switchHostButton = NSButton(title: "切换设备…", target: nil, action: nil)
    private let buttonRow = NSStackView()
    private let dragStrip = DragStripView()
    private let scriptHandler = ShellScriptHandler()
    private var dragHeight: NSLayoutConstraint?
    private var originalLightX: [UInt: CGFloat] = [:]
    private var trafficLightShift: CGFloat = 0
    private var destinations: [ObjectIdentifier: URL] = [:]
    /// 当前载入的应用地址，导航白名单拿它比对 scheme/host/port。
    private var appURL: URL?

    init(host: HostProfile, isPrimaryWindow: Bool = true) {
        self.host = host
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1240, height: 840),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )

        super.init()

        scriptHandler.controller = self
        window.delegate = self

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(windowDidResize),
            name: NSWindow.didResizeNotification,
            object: window
        )

        let bridge = NotificationBridge.shared
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.preferences.isElementFullscreenEnabled = true
        configuration.userContentController.add(scriptHandler, name: "shellLayout")
        configuration.userContentController.add(scriptHandler, name: "shellHosts")
        configuration.userContentController.add(
            bridge.makeMessageHandler(windowId: windowId),
            name: NotificationBridge.messageName
        )
        configuration.userContentController.addUserScript(bridge.userScript(permission: bridge.currentPermission()))
        webView = WKWebView(frame: .zero, configuration: configuration)

        bridge.register(
            windowId: windowId,
            webView: webView,
            hostNameProvider: { [weak self] in
                guard let self, !self.host.isLocal else { return nil }
                return self.host.name
            },
            activate: { [weak self] in
                self?.window.makeKeyAndOrderFront(nil)
            }
        )

        updateWindowTitle()
        window.minSize = NSSize(width: 760, height: 560)
        window.isReleasedWhenClosed = false
        if isPrimaryWindow {
            window.setFrameAutosaveName("EasyPiWebUIWindow")
        }
        window.center()

        // 不要标题栏：标题文字隐藏、标题栏透明，网页铺满整窗，
        // 红黄绿三个按钮浮在网页左上角。
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.titlebarSeparatorStyle = .none
        window.isMovableByWindowBackground = true

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        if #available(macOS 13.3, *) {
            // 允许 Safari 的「开发」菜单连上来调试这个网页
            webView.isInspectable = true
        }

        buildLayout()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        NotificationBridge.shared.unregister(windowId: windowId)
    }

    func setHost(_ nextHost: HostProfile) {
        host = nextHost
        updateWindowTitle()
    }

    func updateHostLabel(_ nextHost: HostProfile) {
        host = nextHost
        updateWindowTitle()
        let nameLiteral = Self.jsLiteral(host.name)
        let titleLiteral = Self.jsLiteral(host.isLocal ? "当前：本机（点击切换设备）" : "当前：\(host.name) · \(host.urlString)（点击切换设备）")
        let isRemote = host.isLocal ? "false" : "true"
        let js = """
        (function () {
          var btn = document.getElementById('easyPiHostSwitch');
          if (!btn) return;
          btn.dataset.remote = \(isRemote) ? '1' : '0';
          btn.title = \(titleLiteral);
          var label = btn.querySelector('.shell-host-name');
          if (label) label.textContent = \(nameLiteral);
          window.dispatchEvent(new Event('resize'));
        })();
        """
        webView.evaluateJavaScript(js)
    }

    private func updateWindowTitle() {
        window.title = host.isLocal ? "Easy-Pi" : "Easy-Pi · \(host.name)"
    }

    /// 壳专用样式：给红黄绿三个按钮、顶部拖动区与设备切换徽章让位。
    /// 只注入到这个窗口，网页项目和浏览器里的版本不受影响。
    private func shellStyleJS() -> String {
        let inset = Int(trafficLightInset.rounded())
        let hostName = Self.jsLiteral(host.name)
        let hostTitle = Self.jsLiteral(host.isLocal ? "当前：本机（点击切换设备）" : "当前：\(host.name) · \(host.urlString)（点击切换设备）")
        let isRemote = host.isLocal ? "false" : "true"
        let css = """
        /* 网页顶边那条线是给浏览器窗口用的，壳里没有标题栏，不需要 */
        .app { border-top: 0 !important; }
        /* 顶栏 52px，内容中心 26pt，和红黄绿三个按钮的中心对齐 */
        /* 53 而不是 52：border-box 下要扣掉 1px 下边框，内容区才是 52，中心正好 26 */
        .topbar { height: 53px !important; }
        /* 侧栏品牌行：下移到按钮下面，左边和按钮左边缘对齐（原 10+6=16 → 9） */
        /* 只补顶部：品牌行的左右对齐交给网页 CSS，两边保持一致 */
        .sidebar-head { padding-top: 38px !important; }
        /* --easy-pi-shell-left 由网页实测「新对话」左边缘后写入，下面再补按钮宽度 60 + 间隙 14 */
        .app.sidebar-hidden .topbar { padding-left: calc(var(--easy-pi-shell-left, \(inset)px) + 74px) !important; }
        /* 会话列表右边缘的对齐已交给网页自己实测（app.js 的 syncSessionPad）。
           壳不再硬编码补 10px：不同 WebKit 版本滚动条占不占宽度不一样，猜会猜错。 */
        /* 折叠按钮放进侧栏时：钉在右上角，和红绿灯同一行（中心 26pt，按钮 30pt → top 11） */
        .sidebar > #menuBtn { position: absolute; top: 11px; right: 10px; z-index: 5; }
        /* 顶栏右侧设备切换徽章：严格走网页变量，自动适配所有皮肤与明暗 */
        #easyPiHostSwitch {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          height: 28px;
          max-width: 170px;
          padding: 0 9px;
          border-radius: var(--radius);
          border: 1px solid var(--border);
          background: var(--paper);
          color: var(--text-2);
          font-size: 12px;
          line-height: 1;
          cursor: pointer;
          transition: background .15s var(--ease), color .15s var(--ease), border-color .15s var(--ease);
        }
        #easyPiHostSwitch[data-remote="1"] {
          border-color: var(--ink);
          color: var(--text-1);
        }
        #easyPiHostSwitch .shell-host-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          flex: none;
          background: var(--text-4);
        }
        #easyPiHostSwitch[data-remote="1"] .shell-host-dot {
          background: var(--green);
        }
        #easyPiHostSwitch .shell-host-name {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        #easyPiHostSwitch .shell-host-caret {
          flex: none;
          font-size: 10px;
          opacity: .75;
        }
        #easyPiHostSwitch:hover,
        #easyPiHostSwitch:focus-visible {
          background: var(--bg-hover);
          color: var(--accent-fg);
          border-color: var(--ink);
          outline: none;
        }
        #easyPiHostSwitch:hover .shell-host-dot,
        #easyPiHostSwitch:focus-visible .shell-host-dot {
          background: var(--accent-fg);
        }
        """
        return """
        (function () {
          var style = document.getElementById('easy-pi-shell-style');
          if (!style) {
            style = document.createElement('style');
            style.id = 'easy-pi-shell-style';
            document.head.appendChild(style);
          }
          style.textContent = \(Self.jsLiteral(css));

          var sidebar = document.querySelector('.sidebar');
          var app = document.getElementById('app');
          var topbar = document.querySelector('.topbar');
          var toggle = document.getElementById('menuBtn');
          if (!sidebar || !app || !topbar || !toggle) { return; }

          var topbarRight = topbar.querySelector('.topbar-right');
          if (topbarRight) {
            var hostBtn = document.getElementById('easyPiHostSwitch');
            if (!hostBtn) {
              hostBtn = document.createElement('button');
              hostBtn.id = 'easyPiHostSwitch';
              hostBtn.type = 'button';
              hostBtn.setAttribute('aria-haspopup', 'menu');
              hostBtn.innerHTML = '<span class="shell-host-dot"></span><span class="shell-host-name"></span><span class="shell-host-caret">▾</span>';
              hostBtn.addEventListener('click', function (event) {
                event.preventDefault();
                event.stopPropagation();
                var r = hostBtn.getBoundingClientRect();
                window.webkit.messageHandlers.shellHosts.postMessage({
                  action: 'popup',
                  x: r.left,
                  y: r.bottom + 4
                });
              });
              topbarRight.insertBefore(hostBtn, topbarRight.firstChild);
            }
            hostBtn.dataset.remote = \(isRemote) ? '1' : '0';
            hostBtn.title = \(hostTitle);
            var labelEl = hostBtn.querySelector('.shell-host-name');
            if (labelEl) labelEl.textContent = \(hostName);
          }

          function placeToggle(collapsed) {
            if (collapsed) {
              if (toggle.parentElement !== topbar) { topbar.insertBefore(toggle, topbar.firstChild); }
            } else if (toggle.parentElement !== sidebar) {
              sidebar.appendChild(toggle);
            }
          }

          // 量一次「新对话」的左边缘：品牌行靠 CSS 自己对齐，这个值给壳算三个按钮的 x
          var newChat = document.querySelector('.new-chat');
          if (newChat) {
            var contentLeft = newChat.getBoundingClientRect().left;
            document.documentElement.style.setProperty('--easy-pi-shell-left', contentLeft + 'px');
            window.webkit.messageHandlers.shellLayout.postMessage({ contentLeft: contentLeft });
          }

          // 顶栏里这几块矩形要留给网页：按钮得能点、能悬停；其余都用来拖窗口。
          function rectOf(node) {
            if (!node) return null;
            var r = node.getBoundingClientRect();
            if (!r.width || !r.height) return null;
            return { x: r.left, y: r.top, w: r.width, h: r.height };
          }

          function hotRects(collapsed) {
            var nodes = [
              document.getElementById('menuBtn'),
              document.getElementById('sidebarResizer'),
              document.getElementById('easyPiHostSwitch')
            ];
            var settings = document.getElementById('settingsBtn');
            if (settings) nodes.push(settings);
            var extras = document.querySelectorAll('.topbar-right button');
            for (var j = 0; j < extras.length; j++) {
              if (nodes.indexOf(extras[j]) === -1) nodes.push(extras[j]);
            }
            if (!collapsed) nodes.push(document.querySelector('.sidebar-head .brand'));
            var out = [];
            for (var i = 0; i < nodes.length; i++) {
              var r = rectOf(nodes[i]);
              if (r) out.push(r);
            }
            return out;
          }

          function report() {
            var collapsed = app.classList.contains('sidebar-hidden');
            placeToggle(collapsed);
            var width = collapsed ? 0 : Math.round(sidebar.getBoundingClientRect().width);
            window.webkit.messageHandlers.shellLayout.postMessage({
              width: width,
              collapsed: collapsed,
              bandHeight: Math.round(topbar.getBoundingClientRect().bottom),
              hotRects: hotRects(collapsed)
            });
          }

          if (!window.__easyPiShellLayout) {
            window.__easyPiShellLayout = true;
            if (window.ResizeObserver) { new ResizeObserver(report).observe(sidebar); }
            new MutationObserver(report).observe(app, { attributes: true, attributeFilter: ['class'] });
            window.addEventListener('resize', report);
          }
          report();
        })();
        """
    }

    /// 把红黄绿三个按钮往下移，让它们的垂直中心和顶栏（52px）的中心对齐。
    func alignTrafficLights() {
        let targetCenterFromTop: CGFloat = 26
        for kind in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
            guard let button = window.standardWindowButton(kind), let bar = button.superview else { continue }
            let key = kind.rawValue
            if originalLightX[key] == nil { originalLightX[key] = button.frame.origin.x }
            let x = (originalLightX[key] ?? button.frame.origin.x) + trafficLightShift
            let y = bar.bounds.height - (targetCenterFromTop + button.frame.height / 2)
            button.setFrameOrigin(NSPoint(x: x, y: y))
        }
    }

    @objc private func windowDidResize() {
        alignTrafficLights()
    }

    func windowDidBecomeKey(_ notification: Notification) {
        onBecomeKey?(self)
    }

    func windowWillClose(_ notification: Notification) {
        webView.stopLoading()
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        NotificationBridge.shared.unregister(windowId: windowId)
        onClose?(self)
    }

    /// 三个按钮右边缘再加一点间隙：侧栏收起时顶栏内容从这里开始。
    private var trafficLightInset: CGFloat {
        guard let zoom = window.standardWindowButton(.zoomButton) else { return 86 }
        return zoom.frame.maxX + 14
    }

    fileprivate func handleShellMessage(_ message: WKScriptMessage) {
        if message.name == "shellHosts" {
            guard let body = message.body as? [String: Any],
                  (body["action"] as? String) == "popup",
                  let menu = onRequestHostMenu?(self) else { return }
            let x = CGFloat((body["x"] as? NSNumber)?.doubleValue ?? 0)
            let bottom = CGFloat((body["y"] as? NSNumber)?.doubleValue ?? 44)
            let y = webView.isFlipped ? bottom : (webView.bounds.height - bottom)
            menu.popUp(positioning: nil, at: NSPoint(x: x, y: y), in: webView)
            return
        }

        guard let body = message.body as? [String: Any] else { return }

        if let contentLeft = (body["contentLeft"] as? NSNumber)?.doubleValue {
            let base = originalLightX[NSWindow.ButtonType.closeButton.rawValue] ?? 9
            trafficLightShift = CGFloat(contentLeft) - base
            alignTrafficLights()
        }

        if let height = (body["bandHeight"] as? NSNumber)?.doubleValue {
            dragHeight?.constant = min(max(CGFloat(height), 34), 90)
        }
        if let rects = body["hotRects"] as? [[String: Any]] {
            dragStrip.hotRects = rects.compactMap { rect in
                guard let x = (rect["x"] as? NSNumber)?.doubleValue,
                      let y = (rect["y"] as? NSNumber)?.doubleValue,
                      let w = (rect["w"] as? NSNumber)?.doubleValue,
                      let h = (rect["h"] as? NSNumber)?.doubleValue else { return nil }
                return NSRect(x: x, y: y, width: w, height: h)
            }
        }
    }

    private static func jsLiteral(_ text: String) -> String {
        guard let data = try? JSONEncoder().encode(text), let json = String(data: data, encoding: .utf8) else {
            return "\"\""
        }
        return json
    }

    private func buildLayout() {
        let container = NSView()

        webView.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(webView)
        overlay.translatesAutoresizingMaskIntoConstraints = false
        overlay.wantsLayer = true
        overlay.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        container.addSubview(overlay)

        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.translatesAutoresizingMaskIntoConstraints = false

        statusLabel.alignment = .center
        statusLabel.isSelectable = true
        statusLabel.textColor = .secondaryLabelColor
        statusLabel.translatesAutoresizingMaskIntoConstraints = false

        retryButton.target = self
        retryButton.action = #selector(retry)
        retryButton.bezelStyle = .rounded

        switchHostButton.target = self
        switchHostButton.action = #selector(openHostMenuFromOverlay)
        switchHostButton.bezelStyle = .rounded

        buttonRow.orientation = .horizontal
        buttonRow.alignment = .centerY
        buttonRow.spacing = 10
        buttonRow.addArrangedSubview(retryButton)
        buttonRow.addArrangedSubview(switchHostButton)
        buttonRow.isHidden = true
        buttonRow.translatesAutoresizingMaskIntoConstraints = false

        let stack = NSStackView(views: [spinner, statusLabel, buttonRow])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        overlay.addSubview(stack)

        dragStrip.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(dragStrip)
        let height = dragStrip.heightAnchor.constraint(equalToConstant: 53)
        dragHeight = height

        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            webView.topAnchor.constraint(equalTo: container.topAnchor),
            webView.bottomAnchor.constraint(equalTo: container.bottomAnchor),

            overlay.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            overlay.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            overlay.topAnchor.constraint(equalTo: container.topAnchor),
            overlay.bottomAnchor.constraint(equalTo: container.bottomAnchor),

            dragStrip.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            dragStrip.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            dragStrip.topAnchor.constraint(equalTo: container.topAnchor),
            height,

            stack.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: overlay.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 560),
            statusLabel.widthAnchor.constraint(lessThanOrEqualToConstant: 520),
        ])

        window.contentView = container
    }

    // MARK: - 遮罩

    func showStarting() {
        if host.isLocal {
            statusLabel.stringValue = "正在启动本机 pi 服务…"
        } else {
            statusLabel.stringValue = "正在连接 \(host.name)（\(host.urlString)）…"
        }
        statusLabel.textColor = .secondaryLabelColor
        buttonRow.isHidden = true
        spinner.isHidden = false
        spinner.startAnimation(nil)
        overlay.isHidden = false
    }

    func showFailure(_ message: String) {
        spinner.stopAnimation(nil)
        spinner.isHidden = true
        statusLabel.stringValue = message
        statusLabel.textColor = .labelColor
        buttonRow.isHidden = false
        overlay.isHidden = false
    }

    @objc private func retry() {
        onRetry?(self)
    }

    @objc private func openHostMenuFromOverlay() {
        guard let menu = onRequestHostMenu?(self) else { return }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: switchHostButton.bounds.height + 4), in: switchHostButton)
    }

    // MARK: - 载入

    func load(_ url: URL) {
        appURL = url
        webView.load(URLRequest(url: url))
    }

    func reload() {
        if webView.url == nil || !overlay.isHidden {
            onRetry?(self)
        } else {
            webView.reload()
        }
    }

    /// 「编辑 → 查找会话」(⌘F)。菜单拦截了按键，这里补发一次同样的键盘事件，
    /// 让网页里那套快捷键逻辑（含展开侧栏）保持唯一一份。
    func focusSearch() {
        let js = "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true }));"
        webView.evaluateJavaScript(js)
    }

    // MARK: - WKNavigationDelegate

    /// 是否是本应用自己的地址（scheme / host / port 全对上）。
    private func isAppURL(_ url: URL) -> Bool {
        guard let appURL,
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else { return false }
        return scheme == appURL.scheme?.lowercased()
            && url.host?.lowercased() == appURL.host?.lowercased()
            && url.port == appURL.port
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }

        if let frame = navigationAction.targetFrame,
           !frame.isMainFrame,
           let url = navigationAction.request.url,
           url.scheme?.lowercased() == "about" {
            decisionHandler(.allow)
            return
        }

        guard let url = navigationAction.request.url,
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            NSLog("[easy-pi-shell] 已拦截跳出服务地址的导航：%@", navigationAction.request.url?.absoluteString ?? "")
            decisionHandler(.cancel)
            return
        }
        if isAppURL(url) {
            decisionHandler(.allow)
            return
        }
        if navigationAction.navigationType == .linkActivated {
            NSWorkspace.shared.open(url)
        }
        NSLog("[easy-pi-shell] 已在内部拦截外站导航：%@", url.absoluteString)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        NSLog("[easy-pi-shell] 页面已载入：%@", webView.url?.absoluteString ?? "")
        webView.evaluateJavaScript(shellStyleJS()) { _, error in
            if let error {
                NSLog("[easy-pi-shell] 样式注入失败：%@", error.localizedDescription)
            }
            self.overlay.isHidden = true
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        reportLoadFailure(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        reportLoadFailure(error)
    }

    private func reportLoadFailure(_ error: Error) {
        let code = (error as NSError).code
        guard code != NSURLErrorCancelled else { return }
        NSLog("[easy-pi-shell] 页面载入失败：%@", error.localizedDescription)
        if host.isLocal {
            showFailure("页面打不开：\(error.localizedDescription)\n\n本机服务可能已经退出，点「重试」重新拉起，或点「切换设备…」改连其他机器。")
        } else {
            showFailure("无法连接到「\(host.name)」（\(host.urlString)）：\n\(error.localizedDescription)\n\n请确认该设备已开机且服务正在运行，或点「切换设备…」改连其他机器。")
        }
    }

    // MARK: - WKUIDelegate

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        guard let url = navigationAction.request.url,
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            NSLog("[easy-pi-shell] 已拦截新窗口请求：%@", navigationAction.request.url?.absoluteString ?? "")
            return nil
        }
        if !isAppURL(url) {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canCreateDirectories = false
        panel.prompt = "选择"
        panel.message = "选择要上传的文件"

        let finish: (NSApplication.ModalResponse) -> Void = { response in
            if response == .OK {
                completionHandler(panel.urls)
            } else {
                completionHandler(nil)
            }
        }

        panel.beginSheetModal(for: window, completionHandler: finish)
    }

    // MARK: - WKDownloadDelegate

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        let fileManager = FileManager.default
        let folder = fileManager.urls(for: .downloadsDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory())
        let name = suggestedFilename.isEmpty ? "download" : suggestedFilename
        let target = Self.uniqueURL(in: folder, filename: name)
        destinations[ObjectIdentifier(download)] = target
        completionHandler(target)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let target = destinations.removeValue(forKey: ObjectIdentifier(download)) else { return }
        NSWorkspace.shared.activateFileViewerSelecting([target])
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        destinations.removeValue(forKey: ObjectIdentifier(download))
        let alert = NSAlert()
        alert.messageText = "下载失败"
        alert.informativeText = error.localizedDescription
        alert.addButton(withTitle: "好")
        alert.runModal()
    }

    private static func uniqueURL(in folder: URL, filename: String) -> URL {
        let fileManager = FileManager.default
        let base = (filename as NSString).deletingPathExtension
        let ext = (filename as NSString).pathExtension
        var candidate = folder.appendingPathComponent(filename)
        var index = 2
        while fileManager.fileExists(atPath: candidate.path) {
            let next = ext.isEmpty ? "\(base) \(index)" : "\(base) \(index).\(ext)"
            candidate = folder.appendingPathComponent(next)
            index += 1
        }
        return candidate
    }
}

/// 盖住整条顶栏的透明拖动区。
/// hotRects 是网页报回来的按钮位置：落在里面的点击/悬停交还给网页，
/// 其余区域按住就拖窗口。
private final class DragStripView: NSView {
    override var isFlipped: Bool { true }
    override var mouseDownCanMoveWindow: Bool { true }

    /// 坐标跟网页 getBoundingClientRect() 一致：左上为原点，单位是 pt。
    var hotRects: [NSRect] = []

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard let parent = superview, !isHidden else { return nil }
        let local = convert(point, from: parent)
        guard bounds.contains(local) else { return nil }
        for rect in hotRects where rect.insetBy(dx: -3, dy: -3).contains(local) {
            return nil
        }
        return self
    }

    // 只靠 mouseDownCanMoveWindow 在这套配置下不生效，显式发起拖动。
    override func mouseDown(with event: NSEvent) {
        window?.performDrag(with: event)
    }
}

/// 弱引用转发：userContentController 会强持 handler，
/// 直接传 self 会跟 webView 形成环。
private final class ShellScriptHandler: NSObject, WKScriptMessageHandler {
    weak var controller: ShellWindowController?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        controller?.handleShellMessage(message)
    }
}
