import AppKit

private final class HostMenuPayload: NSObject {
    weak var controller: ShellWindowController?
    let host: HostProfile
    init(controller: ShellWindowController?, host: HostProfile) {
        self.controller = controller
        self.host = host
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let store = HostStore()
    private var controllers: [ShellWindowController] = []
    private weak var lastActiveController: ShellWindowController?
    private var hostsMenu: NSMenu?
    private var localServer: ServerProcess?
    private var localServerReady = false
    private var localServerStarting = false
    private var localServerWaiters: [(ServerStartResult) -> Void] = []
    private var signalSources: [DispatchSourceSignal] = []

    private var localPort: Int {
        Int(ProcessInfo.processInfo.environment["PORT"] ?? "") ?? ServerProcess.defaultPort
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NotificationBridge.shared.install()
        buildMenu()
        installSignalHandlers()
        let initialHost = resolveInitialHost()
        openWindow(for: initialHost, isPrimary: true, remember: false)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func resolveInitialHost() -> HostProfile? {
        let env = ProcessInfo.processInfo.environment
        if let raw = env["PI_REMOTE_URL"], let url = HostStore.normalizeURL(raw) {
            let label = (env["PI_REMOTE_NAME"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return HostProfile(id: "env-remote", name: label.isEmpty ? (url.host ?? "远程设备") : label, kind: .remote, urlString: url.absoluteString)
        }
        return store.activeHost()
    }

    private func activeController() -> ShellWindowController? {
        if let keyWindow = NSApp.keyWindow, let matched = controllers.first(where: { $0.window === keyWindow }) { return matched }
        if let last = lastActiveController, controllers.contains(where: { $0 === last }) { return last }
        return controllers.first
    }

    private func openWindow(for host: HostProfile?, isPrimary: Bool = false, remember: Bool = true) {
        let controller = ShellWindowController(host: host ?? .localDefault, isPrimaryWindow: isPrimary)
        controller.onLocal = { [weak self] target in self?.connect(controller: target, to: .localDefault, remember: true) }
        controller.onRemote = { [weak self] target, button in self?.chooseRemote(for: target, from: button) }
        controller.onRetry = { [weak self] target in self?.connect(controller: target, to: target.host, remember: false) }
        controller.onRequestHostMenu = { [weak self] target in self?.makeHostMenu(for: target, includeShortcuts: false) ?? NSMenu() }
        controller.onBecomeKey = { [weak self] target in self?.lastActiveController = target; self?.rebuildHostsMenu() }
        controller.onClose = { [weak self] target in
            self?.controllers.removeAll(where: { $0 === target })
            if self?.lastActiveController === target { self?.lastActiveController = self?.controllers.first }
            self?.rebuildHostsMenu()
        }
        if !isPrimary, let anchor = activeController()?.window {
            controller.window.setFrameOrigin(NSPoint(x: anchor.frame.origin.x + 28, y: anchor.frame.origin.y - 28))
        }
        controllers.append(controller)
        lastActiveController = controller
        if host == nil { controller.showWelcome() }
        controller.window.makeKeyAndOrderFront(nil)
        controller.alignTrafficLights()
        if let host { connect(controller: controller, to: host, remember: remember) }
    }

    private func connect(controller: ShellWindowController, to host: HostProfile, remember: Bool) {
        controller.setHost(host)
        controller.showStarting()
        rebuildHostsMenu()

        if host.isLocal {
            let expectedId = host.id
            ensureLocalServer { [weak self, weak controller] result in
                guard let self, let controller, !controller.isChoosingHost, controller.host.id == expectedId else { return }
                switch result {
                case .ready:
                    guard let url = self.localServer?.baseURL else {
                        controller.showWelcome(localIssue: "本机服务地址无效，请重试。")
                        self.rebuildHostsMenu()
                        return
                    }
                    if remember { self.store.setActiveHostId(host.id) }
                    controller.load(url)
                case .failed(let message):
                    controller.showWelcome(localIssue: message)
                    self.rebuildHostsMenu()
                }
            }
            return
        }

        guard let remoteURL = host.remoteURL else {
            controller.showFailure("设备「\(host.name)」的地址无效：\(host.urlString)\n\n请在「设备 → 编辑 / 删除远程设备」中修正地址。")
            return
        }
        if remember && host.id != "env-remote" { store.setActiveHostId(host.id) }
        controller.load(remoteURL)
    }

    private func ensureLocalServer(completion: @escaping (ServerStartResult) -> Void) {
        if localServerStarting { localServerWaiters.append(completion); return }
        if let server = localServer, (server.isProcessRunning || localServerReady) {
            completion(.ready); return
        }
        guard let directory = resolveLocalDirectory() else {
            completion(.failed("未指定本机 easy-pi 项目目录。请从「设备」菜单指定本机项目目录，或选择「连接远程设备」。"))
            return
        }
        NSLog("[easy-pi-shell] 本机服务目录：%@", directory.path)
        let server = ServerProcess(directory: directory, port: localPort)
        localServer = server
        localServerStarting = true
        localServerWaiters.append(completion)

        server.start { [weak self] result in
            guard let self else { return }
            self.localServerStarting = false
            if case .ready = result { self.localServerReady = true }
            let waiters = self.localServerWaiters
            self.localServerWaiters.removeAll()
            if case .failed = result, !server.isProcessRunning {
                self.localServer = nil
                self.localServerReady = false
            }
            for waiter in waiters { waiter(result) }
        }
    }

    private func resolveLocalDirectory() -> URL? {
        if let directory = ServerLocator.locate() { return directory }
        let alert = NSAlert()
        alert.messageText = "找不到本机 easy-pi 项目"
        alert.informativeText = "如果要连接本机 pi，请选一次 easy-pi 目录（里面有 server.js），选完会记住。\n\n如果你只想连接局域网或 Tailscale 上的远程服务器，可以直接取消并切换设备。"
        alert.addButton(withTitle: "选择目录…")
        alert.addButton(withTitle: "暂不选择")
        guard alert.runModal() == .alertFirstButtonReturn, let picked = ServerLocator.askUser() else { return nil }
        ServerLocator.save(picked)
        return picked
    }

    private func installSignalHandlers() {
        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            source.setEventHandler { NSApp.terminate(nil) }
            source.resume()
            signalSources.append(source)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        localServer?.stopAndWait()
        return .terminateNow
    }

    // MARK: - 菜单

    private func menuItem(
        _ title: String,
        action: Selector? = nil,
        key: String = "",
        modifiers: NSEvent.ModifierFlags? = nil,
        target: AnyObject? = nil,
        represented: Any? = nil
    ) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        if let modifiers { item.keyEquivalentModifierMask = modifiers }
        item.target = target
        item.representedObject = represented
        return item
    }

    private func buildMenu() {
        let mainMenu = NSMenu()
        func addSubmenu(_ title: String, _ populate: (NSMenu) -> Void) -> NSMenu {
            let item = NSMenuItem()
            let sub = NSMenu(title: title)
            populate(sub)
            item.submenu = sub
            mainMenu.addItem(item)
            return sub
        }

        _ = addSubmenu("") { m in
            m.addItem(menuItem("关于 Easy-Pi", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:))))
            m.addItem(.separator())
            m.addItem(menuItem("隐藏 Easy-Pi", action: #selector(NSApplication.hide(_:)), key: "h"))
            m.addItem(.separator())
            m.addItem(menuItem("关闭窗口", action: #selector(NSWindow.performClose(_:)), key: "w"))
            m.addItem(.separator())
            m.addItem(menuItem("退出 Easy-Pi", action: #selector(NSApplication.terminate(_:)), key: "q"))
        }
        _ = addSubmenu("编辑") { m in
            m.addItem(menuItem("撤销", action: Selector(("undo:")), key: "z"))
            m.addItem(menuItem("重做", action: Selector(("redo:")), key: "z", modifiers: [.command, .shift]))
            m.addItem(.separator())
            m.addItem(menuItem("剪切", action: #selector(NSText.cut(_:)), key: "x"))
            m.addItem(menuItem("复制", action: #selector(NSText.copy(_:)), key: "c"))
            m.addItem(menuItem("粘贴", action: #selector(NSText.paste(_:)), key: "v"))
            m.addItem(menuItem("全选", action: #selector(NSText.selectAll(_:)), key: "a"))
            m.addItem(.separator())
            m.addItem(menuItem("查找会话", action: #selector(findSessions), key: "f", target: self))
        }
        _ = addSubmenu("显示") { m in
            m.addItem(menuItem("重新载入", action: #selector(reloadPage), key: "r", target: self))
        }
        self.hostsMenu = addSubmenu("设备") { _ in }
        rebuildHostsMenu()
        NSApp.mainMenu = mainMenu
    }

    private func rebuildHostsMenu() {
        guard let hostsMenu else { return }
        populateHostMenu(hostsMenu, for: nil, includeShortcuts: true)
    }

    private func makeHostMenu(for target: ShellWindowController, includeShortcuts: Bool) -> NSMenu {
        let menu = NSMenu(title: "设备")
        populateHostMenu(menu, for: target, includeShortcuts: includeShortcuts)
        return menu
    }

    private func displayAddress(for host: HostProfile) -> String {
        let url = host.isLocal ? URL(string: "http://127.0.0.1:\(localPort)") : host.remoteURL
        guard let url, let hostname = url.host else { return host.isLocal ? "127.0.0.1:\(localPort)" : host.urlString }
        let scheme = url.scheme?.lowercased()
        if let port = url.port, !((scheme == "http" && port == 80) || (scheme == "https" && port == 443)) {
            return "\(hostname):\(port)"
        }
        return hostname
    }

    private func populateHostMenu(_ menu: NSMenu, for target: ShellWindowController?, includeShortcuts: Bool) {
        menu.removeAllItems()
        let hosts = store.loadHosts()
        let current = target ?? activeController()
        let currentHost = current?.isChoosingHost == true ? nil : current?.host

        for (index, host) in hosts.enumerated() {
            let key = includeShortcuts && index < 9 ? "\(index + 1)" : ""
            let item = menuItem("\(host.name) · \(displayAddress(for: host))", action: #selector(switchHostMenuItem(_:)), key: key, target: self, represented: HostMenuPayload(controller: target, host: host))
            item.toolTip = host.isLocal ? "http://127.0.0.1:\(localPort)" : host.urlString
            item.state = (currentHost?.id == host.id) ? .on : .off
            menu.addItem(item)
        }
        menu.addItem(.separator())

        let newWindowItem = menuItem("在新窗口打开")
        let newWindowMenu = NSMenu(title: "在新窗口打开")
        for host in hosts {
            newWindowMenu.addItem(menuItem(host.name, action: #selector(openHostInNewWindowMenuItem(_:)), target: self, represented: HostMenuPayload(controller: target, host: host)))
        }
        newWindowItem.submenu = newWindowMenu
        menu.addItem(newWindowItem)

        menu.addItem(menuItem(
            "添加远程设备…",
            action: #selector(addRemoteHostMenuItem(_:)),
            key: includeShortcuts ? "n" : "",
            modifiers: includeShortcuts ? [.command, .shift] : nil,
            target: self,
            represented: target
        ))

        let remotes = hosts.filter { !$0.isLocal }
        let manageItem = menuItem("编辑 / 删除远程设备")
        if remotes.isEmpty {
            manageItem.isEnabled = false
        } else {
            let manageMenu = NSMenu(title: "编辑 / 删除远程设备")
            for host in remotes {
                let hostItem = menuItem(host.name)
                let actionsMenu = NSMenu(title: host.name)
                let urlLabel = menuItem(host.urlString)
                urlLabel.isEnabled = false
                actionsMenu.addItem(urlLabel)
                actionsMenu.addItem(.separator())
                actionsMenu.addItem(menuItem("编辑…", action: #selector(editRemoteHostMenuItem(_:)), target: self, represented: HostMenuPayload(controller: target, host: host)))
                actionsMenu.addItem(menuItem("删除", action: #selector(deleteRemoteHostMenuItem(_:)), target: self, represented: HostMenuPayload(controller: target, host: host)))
                hostItem.submenu = actionsMenu
                manageMenu.addItem(hostItem)
            }
            manageItem.submenu = manageMenu
        }
        menu.addItem(manageItem)
        menu.addItem(.separator())
        menu.addItem(menuItem("指定本机项目目录…", action: #selector(chooseLocalDirectoryMenuItem), target: self))
    }

    @objc private func reloadPage() { activeController()?.reload() }
    @objc private func findSessions() { activeController()?.focusSearch() }

    @objc private func switchHostMenuItem(_ sender: NSMenuItem) {
        guard let payload = sender.representedObject as? HostMenuPayload else { return }
        if let target = payload.controller ?? activeController() { connect(controller: target, to: payload.host, remember: true) }
        else { openWindow(for: payload.host, isPrimary: controllers.isEmpty, remember: true) }
    }

    @objc private func openHostInNewWindowMenuItem(_ sender: NSMenuItem) {
        guard let payload = sender.representedObject as? HostMenuPayload else { return }
        openWindow(for: payload.host, isPrimary: false, remember: false)
    }

    @objc private func addRemoteHostMenuItem(_ sender: NSMenuItem) {
        presentHostEditor(existing: nil, targetWindow: (sender.representedObject as? ShellWindowController) ?? activeController())
    }

    private func chooseRemote(for controller: ShellWindowController, from button: NSButton) {
        let remotes = store.loadHosts().filter { !$0.isLocal }
        guard !remotes.isEmpty else {
            presentHostEditor(existing: nil, targetWindow: controller)
            return
        }
        let menu = NSMenu()
        for host in remotes {
            let item = menuItem(host.name, action: #selector(switchHostMenuItem(_:)), target: self,
                                represented: HostMenuPayload(controller: controller, host: host))
            item.toolTip = host.urlString
            menu.addItem(item)
        }
        menu.addItem(.separator())
        menu.addItem(menuItem("添加远程设备…", action: #selector(addRemoteHostMenuItem(_:)),
                              target: self, represented: controller))
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.isFlipped ? button.bounds.height + 4 : -4), in: button)
    }

    @objc private func editRemoteHostMenuItem(_ sender: NSMenuItem) {
        guard let payload = sender.representedObject as? HostMenuPayload else { return }
        presentHostEditor(existing: payload.host, targetWindow: payload.controller ?? activeController())
    }

    @objc private func deleteRemoteHostMenuItem(_ sender: NSMenuItem) {
        guard let payload = sender.representedObject as? HostMenuPayload else { return }
        let host = payload.host
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "删除远程设备「\(host.name)」？"
        alert.informativeText = "只会从本机客户端移除快捷入口（\(host.urlString)），不会影响服务器上的会话或文件。"
        alert.addButton(withTitle: "删除")
        alert.addButton(withTitle: "取消")
        guard alert.runModal() == .alertFirstButtonReturn else { return }

        store.removeRemote(id: host.id)
        for controller in controllers where controller.host.id == host.id {
            controller.showWelcome()
        }
        rebuildHostsMenu()
    }

    @objc private func chooseLocalDirectoryMenuItem() {
        guard let picked = ServerLocator.askUser() else { return }
        ServerLocator.save(picked)
        if let server = localServer {
            server.stopAndWait()
            localServer = nil
            localServerReady = false
        }
        let target = activeController()
        for controller in controllers where controller.host.isLocal && (!controller.isChoosingHost || controller === target) {
            connect(controller: controller, to: .localDefault, remember: controller === target)
        }
    }

    private func presentHostEditor(
        existing: HostProfile?,
        targetWindow: ShellWindowController?,
        draftName: String? = nil,
        draftURL: String? = nil,
        errorMessage: String? = nil
    ) {
        let isEditing = existing != nil
        let alert = NSAlert()
        alert.messageText = isEditing ? "编辑远程设备" : "添加远程设备"
        alert.informativeText = errorMessage ?? "给设备起个名字，填入平时在浏览器里打开 Easy-Pi 的地址。如果需要密码，连接后再输入。"
        if errorMessage != nil { alert.alertStyle = .warning }

        let width: CGFloat = 360
        let container = NSView(frame: NSRect(x: 0, y: 0, width: width, height: 108))
        let nameLabel = NSTextField(labelWithString: "设备名称")
        nameLabel.frame = NSRect(x: 0, y: 88, width: width, height: 18)
        nameLabel.font = NSFont.systemFont(ofSize: 12, weight: .medium)
        let nameField = NSTextField(frame: NSRect(x: 0, y: 60, width: width, height: 24))
        nameField.placeholderString = "例如：Ubuntu 局域网 / Ubuntu Tailscale"
        nameField.stringValue = draftName ?? existing?.name ?? ""
        let urlLabel = NSTextField(labelWithString: "服务地址")
        urlLabel.frame = NSRect(x: 0, y: 32, width: width, height: 18)
        urlLabel.font = NSFont.systemFont(ofSize: 12, weight: .medium)
        let urlField = NSTextField(frame: NSRect(x: 0, y: 4, width: width, height: 24))
        urlField.placeholderString = "http://192.168.1.10:30142 或 https://ubuntu.tailnet.ts.net"
        urlField.stringValue = draftURL ?? existing?.urlString ?? ""
        [nameLabel, nameField, urlLabel, urlField].forEach { container.addSubview($0) }

        alert.accessoryView = container
        alert.addButton(withTitle: isEditing ? "保存" : "添加并连接")
        alert.addButton(withTitle: "取消")
        alert.window.initialFirstResponder = nameField
        guard alert.runModal() == .alertFirstButtonReturn else { return }

        let enteredName = nameField.stringValue
        let enteredURL = urlField.stringValue
        let result = existing.map { store.updateRemote(id: $0.id, name: enteredName, rawURL: enteredURL) }
            ?? store.addRemote(name: enteredName, rawURL: enteredURL)

        switch result {
        case .success(let saved):
            rebuildHostsMenu()
            if let existing {
                for controller in controllers where controller.host.id == existing.id {
                    if existing.urlString == saved.urlString { controller.updateHostLabel(saved) }
                    else { connect(controller: controller, to: saved, remember: false) }
                }
            } else if let target = targetWindow ?? activeController() {
                connect(controller: target, to: saved, remember: true)
            } else {
                openWindow(for: saved, isPrimary: controllers.isEmpty, remember: true)
            }
        case .failure(let error):
            presentHostEditor(existing: existing, targetWindow: targetWindow, draftName: enteredName, draftURL: enteredURL, errorMessage: error.localizedDescription)
        }
    }
}
