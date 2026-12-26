import AppKit
import WebKit

/// 单窗口 WKWebView + 连接遮罩 + 顶部拖动区 + 原生文件选择与下载。
final class ShellWindowController: NSObject, NSWindowDelegate, WKNavigationDelegate, WKDownloadDelegate, WKUIDelegate {
    let windowId = UUID().uuidString
    let window: NSWindow
    private(set) var webView: WKWebView!
    private(set) var host: HostProfile
    private(set) var isChoosingHost = false

    var onLocal: ((ShellWindowController) -> Void)?
    var onRemote: ((ShellWindowController, NSButton) -> Void)?
    var onRetry: ((ShellWindowController) -> Void)?
    var onRequestHostMenu: ((ShellWindowController) -> NSMenu)?
    var onBecomeKey: ((ShellWindowController) -> Void)?
    var onClose: ((ShellWindowController) -> Void)?

    private let overlay = NSView()
    private let welcome = NSStackView()
    private let issueRow = NSStackView()
    private var localIssue: String?
    private let statusLabel = NSTextField(wrappingLabelWithString: "")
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
        NotificationCenter.default.addObserver(self, selector: #selector(windowDidResize), name: NSWindow.didResizeNotification, object: window)

        let bridge = NotificationBridge.shared
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.preferences.isElementFullscreenEnabled = true
        config.userContentController.add(scriptHandler, name: "shellLayout")
        config.userContentController.add(scriptHandler, name: "shellHosts")
        config.userContentController.addScriptMessageHandler(bridge.makeMessageHandler(windowId: windowId),
                                                             contentWorld: .page, name: NotificationBridge.messageName)
        config.userContentController.addUserScript(bridge.userScript())
        webView = WKWebView(frame: .zero, configuration: config)

        bridge.register(
            windowId: windowId,
            webView: webView,
            isAppURL: { [weak self] url in self?.isAppURL(url) == true },
            hostNameProvider: { [weak self] in
                guard let self, !self.host.isLocal else { return nil }
                return self.host.name
            },
            activate: { [weak self] in self?.window.makeKeyAndOrderFront(nil) }
        )

        updateWindowTitle()
        window.minSize = NSSize(width: 760, height: 560)
        window.isReleasedWhenClosed = false
        if isPrimaryWindow { window.setFrameAutosaveName("EasyPiWebUIWindow") }
        window.center()
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.titlebarSeparatorStyle = .none
        window.isMovableByWindowBackground = true

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        if #available(macOS 13.3, *) { webView.isInspectable = true }

        buildLayout()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        NotificationBridge.shared.unregister(windowId: windowId)
    }

    func setHost(_ nextHost: HostProfile) {
        if appURL != nil {
            appURL = nil
            webView.stopLoading()
        }
        host = nextHost
        updateWindowTitle()
    }

    private func hostTooltip() -> String {
        host.isLocal ? "当前：本机（点击切换设备）" : "当前：\(host.name) · \(host.urlString)（点击切换设备）"
    }

    func updateHostLabel(_ nextHost: HostProfile) {
        host = nextHost
        updateWindowTitle()
        let isRemote = host.isLocal ? "false" : "true"
        let js = """
        (function () {
          var btn = document.getElementById('easyPiHostSwitch');
          if (!btn) return;
          btn.dataset.remote = \(isRemote) ? '1' : '0';
          btn.title = \(jsLiteral(hostTooltip()));
          var label = btn.querySelector('.shell-host-name');
          if (label) label.textContent = \(jsLiteral(host.name));
          window.dispatchEvent(new Event('resize'));
        })();
        """
        webView.evaluateJavaScript(js)
    }

    private func updateWindowTitle() {
        window.title = host.isLocal ? "Easy-Pi" : "Easy-Pi · \(host.name)"
    }

    private func shellStyleJS() -> String {
        let inset = Int(trafficLightInset.rounded())
        let isRemote = host.isLocal ? "false" : "true"
        let css = """
        .app { border-top: 0 !important; }
        /* 旧版网页没有 Mac 专用布局，保留它的窗口控制键留白。 */
        html:not(.mac-shell) .topbar { height: 53px !important; }
        html:not(.mac-shell) .sidebar-head { padding-top: 38px !important; }
        html:not(.mac-shell) .app.sidebar-hidden .topbar { padding-left: calc(var(--easy-pi-shell-left, \(inset)px) + 74px) !important; }
        html:not(.mac-shell) .sidebar > #menuBtn { position: absolute; top: 11px; right: 10px; z-index: 5; }
        #easyPiHostSwitch {
          display: inline-flex; align-items: center; gap: 5px; height: 28px; max-width: 170px; padding: 0 9px;
          border-radius: var(--radius); border: 1px solid var(--border); background: var(--paper); color: var(--text-2);
          font-size: 12px; line-height: 1; cursor: pointer;
          transition: background .15s var(--ease), color .15s var(--ease), border-color .15s var(--ease);
        }
        #easyPiHostSwitch[data-remote="1"] { border-color: var(--ink); color: var(--text-1); }
        #easyPiHostSwitch .shell-host-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--text-4); }
        #easyPiHostSwitch[data-remote="1"] .shell-host-dot { background: var(--green); }
        #easyPiHostSwitch .shell-host-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        #easyPiHostSwitch:hover, #easyPiHostSwitch:focus-visible { background: var(--bg-hover); color: var(--accent-fg); border-color: var(--ink); outline: none; }
        #easyPiHostSwitch:hover .shell-host-dot, #easyPiHostSwitch:focus-visible .shell-host-dot { background: var(--accent-fg); }
        """
        return """
        (function () {
          var style = document.getElementById('easy-pi-shell-style');
          if (!style) { style = document.createElement('style'); style.id = 'easy-pi-shell-style'; document.head.appendChild(style); }
          style.textContent = \(jsLiteral(css));

          var sidebar = document.querySelector('.sidebar'), app = document.getElementById('app');
          var topbar = document.querySelector('.topbar'), toggle = document.getElementById('menuBtn');
          if (!sidebar || !app || !topbar || !toggle) return;

          var topbarRight = topbar.querySelector('.topbar-right');
          if (topbarRight) {
            var hostBtn = document.getElementById('easyPiHostSwitch');
            if (!hostBtn) {
              hostBtn = document.createElement('button');
              hostBtn.id = 'easyPiHostSwitch'; hostBtn.type = 'button'; hostBtn.setAttribute('aria-haspopup', 'menu');
              hostBtn.innerHTML = '<span class="shell-host-dot"></span><span class="shell-host-name"></span>';
              hostBtn.addEventListener('click', function (event) {
                event.preventDefault(); event.stopPropagation();
                var r = hostBtn.getBoundingClientRect();
                window.webkit.messageHandlers.shellHosts.postMessage({ action: 'popup', x: r.left, y: r.bottom + 4 });
              });
              topbarRight.insertBefore(hostBtn, topbarRight.firstChild);
            }
            hostBtn.dataset.remote = \(isRemote) ? '1' : '0';
            hostBtn.title = \(jsLiteral(hostTooltip()));
            var labelEl = hostBtn.querySelector('.shell-host-name');
            if (labelEl) labelEl.textContent = \(jsLiteral(host.name));
          }

          function placeToggle(collapsed) {
            if (collapsed) { if (toggle.parentElement !== topbar) topbar.insertBefore(toggle, topbar.firstChild); }
            else if (toggle.parentElement !== sidebar) sidebar.appendChild(toggle);
          }

          var mark = sidebar.querySelector('.brand-mark') || sidebar.querySelector('.new-chat');
          if (mark) {
            var contentLeft = mark.getBoundingClientRect().left - sidebar.getBoundingClientRect().left;
            document.documentElement.style.setProperty('--easy-pi-shell-left', contentLeft + 'px');
            window.webkit.messageHandlers.shellLayout.postMessage({ contentLeft: contentLeft });
          }

          function hotRects(collapsed) {
            var nodes = [document.getElementById('menuBtn'), document.getElementById('sidebarResizer'), document.getElementById('easyPiHostSwitch')];
            var extras = document.querySelectorAll('.topbar-right button, .topbar-title button');
            for (var j = 0; j < extras.length; j++) if (nodes.indexOf(extras[j]) === -1) nodes.push(extras[j]);
            if (!collapsed) nodes.push(sidebar.querySelector('.brand'), document.getElementById('piVersionBadge'));
            var out = [];
            for (var i = 0; i < nodes.length; i++) {
              if (!nodes[i]) continue;
              var r = nodes[i].getBoundingClientRect();
              if (r.width && r.height) out.push({ x: r.left, y: r.top, w: r.width, h: r.height });
            }
            return out;
          }

          function report() {
            var collapsed = app.classList.contains('sidebar-hidden');
            placeToggle(collapsed);
            window.webkit.messageHandlers.shellLayout.postMessage({
              bandHeight: Math.round(topbar.getBoundingClientRect().bottom),
              hotRects: hotRects(collapsed)
            });
          }

          var reportRaf = 0;
          function scheduleReport() {
            if (reportRaf) return;
            reportRaf = requestAnimationFrame(function () { reportRaf = 0; report(); });
          }

          if (!window.__easyPiShellLayout) {
            window.__easyPiShellLayout = true;
            if (window.ResizeObserver) {
              var observer = new ResizeObserver(scheduleReport);
              observer.observe(sidebar);
              topbar.querySelectorAll('.title-text, .topbar-title button').forEach(node => observer.observe(node));
            }
            new MutationObserver(scheduleReport).observe(app, { attributes: true, attributeFilter: ['class'] });
            window.addEventListener('resize', scheduleReport);
          }
          report();
        })();
        """
    }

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

    @objc private func windowDidResize() { alignTrafficLights() }
    func windowDidBecomeKey(_ notification: Notification) { onBecomeKey?(self) }

    func windowWillClose(_ notification: Notification) {
        webView.stopLoading()
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        NotificationBridge.shared.unregister(windowId: windowId)
        onClose?(self)
    }

    private var trafficLightInset: CGFloat {
        guard let zoom = window.standardWindowButton(.zoomButton) else { return 86 }
        return zoom.frame.maxX + 14
    }

    fileprivate func handleShellMessage(_ message: WKScriptMessage) {
        guard let body = message.body as? [String: Any] else { return }
        if message.name == "shellHosts" {
            guard (body["action"] as? String) == "popup", let menu = onRequestHostMenu?(self) else { return }
            let x = CGFloat((body["x"] as? NSNumber)?.doubleValue ?? 0)
            let bottom = CGFloat((body["y"] as? NSNumber)?.doubleValue ?? 44)
            let y = webView.isFlipped ? bottom : (webView.bounds.height - bottom)
            menu.popUp(positioning: nil, at: NSPoint(x: x, y: y), in: webView)
            return
        }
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

    private func buildLayout() {
        let container = NSView()
        webView.translatesAutoresizingMaskIntoConstraints = false
        overlay.translatesAutoresizingMaskIntoConstraints = false
        overlay.wantsLayer = true
        overlay.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        dragStrip.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(webView)
        container.addSubview(overlay)
        container.addSubview(dragStrip)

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

        buildWelcome()
        let stack = NSStackView(views: [welcome, spinner, statusLabel, buttonRow])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        overlay.addSubview(stack)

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

    private func buildWelcome() {
        let iconSize: CGFloat = 88
        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.widthAnchor.constraint(equalToConstant: iconSize).isActive = true
        icon.heightAnchor.constraint(equalToConstant: iconSize).isActive = true
        let title = NSTextField(labelWithString: "Easy-Pi")
        title.font = .systemFont(ofSize: 24, weight: .semibold)
        let local = DeviceChoiceButton(symbol: "desktopcomputer", name: "使用这台 Mac",
                                       detail: "用本机的 pi 处理这台电脑上的项目",
                                       target: self, action: #selector(chooseLocal))
        let remote = DeviceChoiceButton(symbol: "network", name: "连接远程设备",
                                        detail: "使用另一台电脑上的 pi 和项目",
                                        target: self, action: #selector(chooseRemote(_:)))

        let notice = NSTextField(labelWithString: "这台 Mac 暂时无法运行 pi")
        notice.textColor = .secondaryLabelColor
        notice.font = .systemFont(ofSize: 12)
        let details = NSButton(title: "查看原因", target: self, action: #selector(showLocalIssue))
        details.bezelStyle = .inline
        details.controlSize = .small
        issueRow.orientation = .horizontal
        issueRow.alignment = .centerY
        issueRow.addArrangedSubview(notice)
        issueRow.addArrangedSubview(details)

        welcome.orientation = .vertical
        welcome.alignment = .centerX
        welcome.spacing = 10
        // 底部留出与图标及其间距等高的空白，让标题和设备选项居中。
        welcome.edgeInsets = NSEdgeInsets(top: 0, left: 0, bottom: iconSize + welcome.spacing, right: 0)
        for view in [icon, title, local, remote, issueRow] as [NSView] { welcome.addArrangedSubview(view) }
        welcome.setCustomSpacing(24, after: title)
        welcome.setCustomSpacing(16, after: remote)
        welcome.isHidden = true
    }

    func showWelcome(localIssue: String? = nil) {
        setHost(.localDefault)
        // 删除当前设备或本机启动失败后，断开遮罩后面旧页面的连接。
        if webView.url != nil { webView.loadHTMLString("", baseURL: nil) }
        self.localIssue = localIssue
        issueRow.isHidden = localIssue == nil
        isChoosingHost = true
        welcome.isHidden = false
        spinner.stopAnimation(nil)
        spinner.isHidden = true
        statusLabel.isHidden = true
        buttonRow.isHidden = true
        dragStrip.isHidden = false
        dragStrip.hotRects = []
        overlay.isHidden = false
    }

    @objc private func chooseLocal() { onLocal?(self) }
    @objc private func chooseRemote(_ sender: NSButton) { onRemote?(self, sender) }

    @objc private func showLocalIssue() {
        guard let localIssue else { return }
        let alert = NSAlert()
        alert.messageText = "无法在这台 Mac 上运行 pi"
        alert.informativeText = localIssue
        alert.addButton(withTitle: "知道了")
        alert.beginSheetModal(for: window, completionHandler: nil)
    }

    func showStarting() {
        isChoosingHost = false
        welcome.isHidden = true
        statusLabel.isHidden = false
        statusLabel.stringValue = host.isLocal ? "正在启动本机 pi 服务…" : "正在连接 \(host.name)（\(host.urlString)）…"
        statusLabel.textColor = .secondaryLabelColor
        buttonRow.isHidden = true
        spinner.isHidden = false
        spinner.startAnimation(nil)
        overlay.isHidden = false
    }

    func showFailure(_ message: String) {
        guard !isChoosingHost else { return }
        spinner.stopAnimation(nil)
        spinner.isHidden = true
        statusLabel.stringValue = message
        statusLabel.textColor = .labelColor
        buttonRow.isHidden = false
        overlay.isHidden = false
    }

    @objc private func retry() { onRetry?(self) }

    @objc private func openHostMenuFromOverlay() {
        guard let menu = onRequestHostMenu?(self) else { return }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: switchHostButton.bounds.height + 4), in: switchHostButton)
    }

    func load(_ url: URL) {
        appURL = url
        webView.load(URLRequest(url: url))
    }

    func reload() {
        guard !isChoosingHost else { return }
        if webView.url == nil || !overlay.isHidden { onRetry?(self) } else { webView.reload() }
    }

    func focusSearch() {
        webView.evaluateJavaScript("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true }));")
    }

    private func isAppURL(_ url: URL) -> Bool {
        guard let appURL, let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
        return scheme == appURL.scheme?.lowercased() && url.host?.lowercased() == appURL.host?.lowercased() && url.port == appURL.port
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if appURL == nil, navigationAction.request.url?.absoluteString == "about:blank" {
            decisionHandler(.allow); return
        }
        if navigationAction.shouldPerformDownload { decisionHandler(.download); return }
        if let frame = navigationAction.targetFrame, !frame.isMainFrame, navigationAction.request.url?.scheme?.lowercased() == "about" {
            decisionHandler(.allow); return
        }
        guard let url = navigationAction.request.url, let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            NSLog("[easy-pi-shell] 已拦截跳出服务地址的导航：%@", navigationAction.request.url?.absoluteString ?? "")
            decisionHandler(.cancel); return
        }
        if isAppURL(url) { decisionHandler(.allow); return }
        if navigationAction.navigationType == .linkActivated { NSWorkspace.shared.open(url) }
        NSLog("[easy-pi-shell] 已在内部拦截外站导航：%@", url.absoluteString)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let url = webView.url, isAppURL(url) else { return }
        NSLog("[easy-pi-shell] 页面已载入：%@", webView.url?.absoluteString ?? "")
        webView.evaluateJavaScript(shellStyleJS()) { [weak self] _, error in
            guard let self, self.isAppURL(url) else { return }
            if let error { NSLog("[easy-pi-shell] 样式注入失败：%@", error.localizedDescription) }
            self.overlay.isHidden = true
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { reportLoadFailure(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { reportLoadFailure(error) }

    private func reportLoadFailure(_ error: Error) {
        guard appURL != nil, (error as NSError).code != NSURLErrorCancelled else { return }
        NSLog("[easy-pi-shell] 页面载入失败：%@", error.localizedDescription)
        showFailure(
            host.isLocal
                ? "页面打不开：\(error.localizedDescription)\n\n本机服务可能已经退出，点「重试」重新拉起，或点「切换设备…」改连其他机器。"
                : "无法连接到「\(host.name)」（\(host.urlString)）：\n\(error.localizedDescription)\n\n请确认该设备已开机且服务正在运行，或点「切换设备…」改连其他机器。"
        )
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url, let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            NSLog("[easy-pi-shell] 已拦截新窗口请求：%@", navigationAction.request.url?.absoluteString ?? "")
            return nil
        }
        if !isAppURL(url) { NSWorkspace.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canCreateDirectories = false
        panel.prompt = "选择"
        panel.message = "选择要上传的文件"
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSHomeDirectory())
        let target = Self.uniqueURL(in: folder, filename: suggestedFilename.isEmpty ? "download" : suggestedFilename)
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
        let fm = FileManager.default
        let base = (filename as NSString).deletingPathExtension
        let ext = (filename as NSString).pathExtension
        var candidate = folder.appendingPathComponent(filename)
        var index = 2
        while fm.fileExists(atPath: candidate.path) {
            candidate = folder.appendingPathComponent(ext.isEmpty ? "\(base) \(index)" : "\(base) \(index).\(ext)")
            index += 1
        }
        return candidate
    }
}

/// 整行是一个原生按钮，键盘焦点、读屏和点击区域一致。
private final class DeviceChoiceButton: NSButton {
    private var hovered = false { didSet { needsDisplay = true } }

    init(symbol: String, name: String, detail: String, target: AnyObject, action: Selector) {
        super.init(frame: .zero)
        self.target = target
        self.action = action
        title = ""
        isBordered = false
        focusRingType = .exterior
        setAccessibilityLabel(name)
        setAccessibilityHelp(detail)

        let icon = NSImageView()
        icon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        icon.symbolConfiguration = .init(pointSize: 22, weight: .regular)
        icon.contentTintColor = .labelColor
        let heading = NSTextField(labelWithString: name)
        heading.font = .systemFont(ofSize: 15, weight: .semibold)
        let caption = NSTextField(labelWithString: detail)
        caption.font = .systemFont(ofSize: 12)
        caption.textColor = .secondaryLabelColor
        let text = NSStackView(views: [heading, caption])
        text.orientation = .vertical
        text.alignment = .leading
        text.spacing = 4
        let arrow = NSImageView()
        arrow.image = NSImage(systemSymbolName: "chevron.right", accessibilityDescription: nil)
        arrow.symbolConfiguration = .init(pointSize: 12, weight: .medium)
        arrow.contentTintColor = .secondaryLabelColor
        for view in [icon, text, arrow] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            addSubview(view)
            view.centerYAnchor.constraint(equalTo: centerYAnchor).isActive = true
        }
        translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            widthAnchor.constraint(equalToConstant: 388),
            heightAnchor.constraint(equalToConstant: 74),
            icon.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 18),
            icon.widthAnchor.constraint(equalToConstant: 32),
            text.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 14),
            text.trailingAnchor.constraint(lessThanOrEqualTo: arrow.leadingAnchor, constant: -10),
            arrow.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -18)
        ])
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.inVisibleRect, .mouseEnteredAndExited, .activeInKeyWindow],
                                       owner: self, userInfo: nil))
    }

    required init?(coder: NSCoder) { return nil }

    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
    override func mouseEntered(with event: NSEvent) { hovered = true }
    override func mouseExited(with event: NSEvent) { hovered = false }

    private var outline: NSBezierPath {
        NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 14, yRadius: 14)
    }

    override var focusRingMaskBounds: NSRect { bounds }
    override func drawFocusRingMask() { outline.fill() }
    override func draw(_ dirtyRect: NSRect) {
        let shape = outline
        let pressed = cell?.isHighlighted == true
        NSColor.controlBackgroundColor.setFill()
        shape.fill()
        if hovered || pressed {
            NSColor.controlAccentColor.withAlphaComponent(pressed ? 0.15 : 0.06).setFill()
            shape.fill()
        }
        (hovered || pressed ? NSColor.controlAccentColor.withAlphaComponent(0.55) : NSColor.separatorColor).setStroke()
        shape.stroke()
    }
}

private final class DragStripView: NSView {
    override var isFlipped: Bool { true }
    override var mouseDownCanMoveWindow: Bool { true }
    var hotRects: [NSRect] = []

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard let parent = superview, !isHidden else { return nil }
        let local = convert(point, from: parent)
        guard bounds.contains(local) else { return nil }
        for rect in hotRects where rect.insetBy(dx: -3, dy: -3).contains(local) { return nil }
        return self
    }

    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
}

private final class ShellScriptHandler: NSObject, WKScriptMessageHandler {
    weak var controller: ShellWindowController?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        controller?.handleShellMessage(message)
    }
}
