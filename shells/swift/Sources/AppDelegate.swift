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
    private var localServerStarting = false
    private var localServerWaiters: [(ServerStartResult) -> Void] = []
    private var signalSources: [DispatchSourceSignal] = []

    private var localPort: Int {
        Int(ProcessInfo.processInfo.environment["PORT"] ?? "") ?? ServerProcess.defaultPort
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // 通知中心要在启动流程结束前认好 delegate，点击系统通知才能把窗口叫回来
        NotificationBridge.shared.install()
        buildMenu()
        installSignalHandlers()

        let initialHost = resolveInitialHost()
        openWindow(for: initialHost, isPrimary: true, remember: initialHost.id != "env-remote")
        NSApp.activate(ignoringOtherApps: true)
    }

    private func resolveInitialHost() -> HostProfile {
        let env = ProcessInfo.processInfo.environment
        if let raw = env["PI_REMOTE_URL"], let url = HostStore.normalizeURL(raw) {
            let label = (env["PI_REMOTE_NAME"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let name = label.isEmpty ? (url.host ?? "远程设备") : label
            return HostProfile(id: "env-remote", name: name, kind: .remote, urlString: url.absoluteString)
        }
        return store.activeHost()
    }

    // MARK: - 窗口与连接

    private func activeController() -> ShellWindowController? {
        if let keyWindow = NSApp.keyWindow,
           let matched = controllers.first(where: { $0.window === keyWindow }) {
            return matched
        }
        if let last = lastActiveController, controllers.contains(where: { $0 === last }) {
            return last
        }
        return controllers.first
    }

    private func openWindow(for host: HostProfile, isPrimary: Bool = false, remember: Bool = true) {
        let controller = ShellWindowController(host: host, isPrimaryWindow: isPrimary)
        controller.onRetry = { [weak self] target in
            self?.connect(controller: target, to: target.host, remember: false)
        }
        controller.onRequestHostMenu = { [weak self] target in
            self?.makeHostMenu(for: target, includeShortcuts: false) ?? NSMenu()
        }
        controller.onBecomeKey = { [weak self] target in
            self?.lastActiveController = target
            self?.rebuildHostsMenu()
        }
        controller.onClose = { [weak self] target in
            self?.controllers.removeAll(where: { $0 === target })
            if self?.lastActiveController === target {
                self?.lastActiveController = self?.controllers.first
            }
            self?.rebuildHostsMenu()
        }

        if !isPrimary, let anchor = activeController()?.window {
            var origin = anchor.frame.origin
            origin.x += 28
            origin.y -= 28
            controller.window.setFrameOrigin(origin)
        }

        controllers.append(controller)
        lastActiveController = controller

        controller.window.makeKeyAndOrderFront(nil)
        controller.alignTrafficLights()
        connect(controller: controller, to: host, remember: remember)
    }

    private func connect(controller: ShellWindowController, to host: HostProfile, remember: Bool) {
        controller.setHost(host)
        if remember && host.id != "env-remote" {
            store.setActiveHostId(host.id)
        }
        rebuildHostsMenu()
        controller.showStarting()

        if host.isLocal {
            let expectedId = host.id
            ensureLocalServer { [weak self, weak controller] result in
                guard let self, let controller, controller.host.id == expectedId else { return }
                switch result {
                case .ready:
                    if let url = self.localServer?.baseURL {
                        controller.load(url)
                    } else {
                        controller.showFailure("本机服务地址无效，请重试。")
                    }
                case .failed(let message):
                    NSLog("[easy-pi-shell] 本机服务启动失败：%@", message)
                    controller.showFailure(message)
                }
            }
            return
        }

        guard let remoteURL = host.remoteURL else {
            controller.showFailure("设备「\(host.name)」的地址无效：\(host.urlString)\n\n请在「设备 → 编辑 / 删除远程设备」中修正地址。")
            return
        }
        NSLog("[easy-pi-shell] 连接远程设备：%@ -> %@", host.name, remoteURL.absoluteString)
        controller.load(remoteURL)
    }

    private func ensureLocalServer(completion: @escaping (ServerStartResult) -> Void) {
        if let server = localServer, server.isProcessRunning {
            completion(.ready)
            return
        }
        if localServerStarting {
            localServerWaiters.append(completion)
            return
        }

        guard let directory = resolveLocalDirectory() else {
            completion(.failed(
                "未指定本机 easy-pi 项目目录。\n\n你可以点「切换设备…」直接连接局域网或 Tailscale 上的远程服务器，或在顶栏菜单「设备 → 指定本机项目目录…」重新选择。"
            ))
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
            let waiters = self.localServerWaiters
            self.localServerWaiters.removeAll()
            if case .failed = result, !server.isProcessRunning {
                self.localServer = nil
            }
            for waiter in waiters {
                waiter(result)
            }
        }
    }

    private func resolveLocalDirectory() -> URL? {
        if let directory = ServerLocator.locate() {
            return directory
        }
        let alert = NSAlert()
        alert.messageText = "找不到本机 easy-pi 项目"
        alert.informativeText = "如果要连接本机 pi，请选一次 easy-pi 目录（里面有 server.js），选完会记住。\n\n如果你只想连接局域网或 Tailscale 上的远程服务器，可以直接取消并切换设备。"
        alert.addButton(withTitle: "选择目录…")
        alert.addButton(withTitle: "暂不选择")
        guard alert.runModal() == .alertFirstButtonReturn, let picked = ServerLocator.askUser() else {
            return nil
        }
        ServerLocator.save(picked)
        return picked
    }

    // MARK: - 生命周期

    /// `kill` 和系统关机发的 SIGTERM 默认会直接结束进程，
    /// 那样自己起的 node 就漏在外面了。接住信号，走正常退出流程。
    private func installSignalHandlers() {
        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            source.setEventHandler {
                NSApp.terminate(nil)
            }
            source.resume()
            signalSources.append(source)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    /// 关窗即退出。退出前只回收本 App 自己拉起的那个本机 node，远程服务器与终端里跑的不动。
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        localServer?.stopAndWait()
        return .terminateNow
    }

    // MARK: - 菜单

    private func buildMenu() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appItem.submenu = appMenu
        appMenu.addItem(
            withTitle: "关于 Easy-Pi",
            action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
            keyEquivalent: ""
        )
        appMenu.addItem(.separator())
        appMenu.addItem(
            withTitle: "隐藏 Easy-Pi",
            action: #selector(NSApplication.hide(_:)),
            keyEquivalent: "h"
        )
        appMenu.addItem(.separator())
        appMenu.addItem(
            withTitle: "关闭窗口",
            action: #selector(NSWindow.performClose(_:)),
            keyEquivalent: "w"
        )
        appMenu.addItem(.separator())
        appMenu.addItem(
            withTitle: "退出 Easy-Pi",
            action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        )

        // 没有这组菜单，⌘C / ⌘V 在网页里不会生效
        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "编辑")
        editItem.submenu = editMenu
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenu.addItem(.separator())
        // WKWebView 没有系统查找栏；菜单项比网页按键更靠前，保证 ⌘F 一定生效。
        let find = NSMenuItem(title: "查找会话", action: #selector(findSessions), keyEquivalent: "f")
        find.target = self
        editMenu.addItem(find)

        let viewItem = NSMenuItem()
        mainMenu.addItem(viewItem)
        let viewMenu = NSMenu(title: "显示")
        viewItem.submenu = viewMenu
        let reload = NSMenuItem(title: "重新载入", action: #selector(reloadPage), keyEquivalent: "r")
        reload.target = self
        viewMenu.addItem(reload)

        let hostsItem = NSMenuItem()
        mainMenu.addItem(hostsItem)
        let hostsSubmenu = NSMenu(title: "设备")
        hostsItem.submenu = hostsSubmenu
        self.hostsMenu = hostsSubmenu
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
        let url: URL?
        if host.isLocal {
            url = URL(string: "http://127.0.0.1:\(localPort)")
        } else {
            url = host.remoteURL
        }
        guard let url, let hostname = url.host else {
            return host.isLocal ? "127.0.0.1:\(localPort)" : host.urlString
        }
        let scheme = url.scheme?.lowercased()
        if let port = url.port {
            let isDefault = (scheme == "http" && port == 80) || (scheme == "https" && port == 443)
            if !isDefault {
                return "\(hostname):\(port)"
            }
        }
        return hostname
    }

    private func populateHostMenu(_ menu: NSMenu, for target: ShellWindowController?, includeShortcuts: Bool) {
        menu.removeAllItems()
        let hosts = store.loadHosts()
        let currentHost = (target ?? activeController())?.host

        for (index, host) in hosts.enumerated() {
            let address = displayAddress(for: host)
            let title = "\(host.name) · \(address)"
            let key = includeShortcuts && index < 9 ? "\(index + 1)" : ""
            let item = NSMenuItem(title: title, action: #selector(switchHostMenuItem(_:)), keyEquivalent: key)
            item.target = self
            item.toolTip = host.isLocal ? "http://127.0.0.1:\(localPort)" : host.urlString
            item.representedObject = HostMenuPayload(controller: target, host: host)
            item.state = (currentHost?.id == host.id) ? .on : .off
            menu.addItem(item)
        }

        menu.addItem(.separator())

        let newWindowItem = NSMenuItem(title: "在新窗口打开", action: nil, keyEquivalent: "")
        let newWindowMenu = NSMenu(title: "在新窗口打开")
        for host in hosts {
            let item = NSMenuItem(title: host.name, action: #selector(openHostInNewWindowMenuItem(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = HostMenuPayload(controller: target, host: host)
            newWindowMenu.addItem(item)
        }
        newWindowItem.submenu = newWindowMenu
        menu.addItem(newWindowItem)

        let addItem = NSMenuItem(
            title: "添加远程设备…",
            action: #selector(addRemoteHostMenuItem(_:)),
            keyEquivalent: includeShortcuts ? "n" : ""
        )
        if includeShortcuts {
            addItem.keyEquivalentModifierMask = [.command, .shift]
        }
        addItem.target = self
        addItem.representedObject = target
        menu.addItem(addItem)

        let remotes = hosts.filter { !$0.isLocal }
        let manageItem = NSMenuItem(title: "编辑 / 删除远程设备", action: nil, keyEquivalent: "")
        if remotes.isEmpty {
            manageItem.isEnabled = false
        } else {
            let manageMenu = NSMenu(title: "编辑 / 删除远程设备")
            for host in remotes {
                let hostItem = NSMenuItem(title: host.name, action: nil, keyEquivalent: "")
                let actionsMenu = NSMenu(title: host.name)

                let urlLabel = NSMenuItem(title: host.urlString, action: nil, keyEquivalent: "")
                urlLabel.isEnabled = false
                actionsMenu.addItem(urlLabel)
                actionsMenu.addItem(.separator())

                let editAction = NSMenuItem(title: "编辑…", action: #selector(editRemoteHostMenuItem(_:)), keyEquivalent: "")
                editAction.target = self
                editAction.representedObject = HostMenuPayload(controller: target, host: host)
                actionsMenu.addItem(editAction)

                let deleteAction = NSMenuItem(title: "删除", action: #selector(deleteRemoteHostMenuItem(_:)), keyEquivalent: "")
                deleteAction.target = self
                deleteAction.representedObject = HostMenuPayload(controller: target, host: host)
                actionsMenu.addItem(deleteAction)

                hostItem.submenu = actionsMenu
                manageMenu.addItem(hostItem)
            }
            manageItem.submenu = manageMenu
        }
        menu.addItem(manageItem)

        menu.addItem(.separator())

        let pickLocalDir = NSMenuItem(
            title: "指定本机项目目录…",
            action: #selector(chooseLocalDirectoryMenuItem),
            keyEquivalent: ""
        )
        pickLocalDir.target = self
        menu.addItem(pickLocalDir)
    }

    // MARK: - 菜单响应

    @objc private func reloadPage() {
        activeController()?.reload()
    }

    @objc private func findSessions() {
        activeController()?.focusSearch()
    }

    @objc private func switchHostMenuItem(_ sender: NSMenuItem) {
        guard let payload = sender.representedObject as? HostMenuPayload else { return }
        if let target = payload.controller ?? activeController() {
            connect(controller: target, to: payload.host, remember: true)
        } else {
            openWindow(for: payload.host, isPrimary: controllers.isEmpty, remember: true)
        }
    }

    @objc private func openHostInNewWindowMenuItem(_ sender: NSMenuItem) {
        guard let payload = sender.representedObject as? HostMenuPayload else { return }
        openWindow(for: payload.host, isPrimary: false, remember: false)
    }

    @objc private func addRemoteHostMenuItem(_ sender: NSMenuItem) {
        let target = (sender.representedObject as? ShellWindowController) ?? activeController()
        presentHostEditor(existing: nil, targetWindow: target)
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
            connect(controller: controller, to: HostProfile.localDefault, remember: true)
        }
        rebuildHostsMenu()
    }

    @objc private func chooseLocalDirectoryMenuItem() {
        guard let picked = ServerLocator.askUser() else { return }
        ServerLocator.save(picked)
        if let server = localServer {
            server.stopAndWait()
            localServer = nil
        }
        for controller in controllers where controller.host.isLocal {
            connect(controller: controller, to: HostProfile.localDefault, remember: false)
        }
    }

    // MARK: - 添加 / 编辑远程设备弹窗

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
        alert.informativeText = errorMessage
            ?? "支持局域网直连（如 http://192.168.1.10:30142）或 Tailscale 地址（如 https://ubuntu.tailnet.ts.net）。"
        if errorMessage != nil {
            alert.alertStyle = .warning
        }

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

        container.addSubview(nameLabel)
        container.addSubview(nameField)
        container.addSubview(urlLabel)
        container.addSubview(urlField)

        alert.accessoryView = container
        alert.addButton(withTitle: isEditing ? "保存" : "添加并连接")
        alert.addButton(withTitle: "取消")
        alert.window.initialFirstResponder = nameField

        guard alert.runModal() == .alertFirstButtonReturn else { return }

        let enteredName = nameField.stringValue
        let enteredURL = urlField.stringValue
        let result: Result<HostProfile, HostValidationError>
        if let existing {
            result = store.updateRemote(id: existing.id, name: enteredName, rawURL: enteredURL)
        } else {
            result = store.addRemote(name: enteredName, rawURL: enteredURL)
        }

        switch result {
        case .success(let saved):
            rebuildHostsMenu()
            if let existing {
                for controller in controllers where controller.host.id == existing.id {
                    if existing.urlString == saved.urlString {
                        controller.updateHostLabel(saved)
                    } else {
                        connect(controller: controller, to: saved, remember: false)
                    }
                }
            } else if let target = targetWindow ?? activeController() {
                connect(controller: target, to: saved, remember: true)
            } else {
                openWindow(for: saved, isPrimary: controllers.isEmpty, remember: true)
            }
        case .failure(let error):
            presentHostEditor(
                existing: existing,
                targetWindow: targetWindow,
                draftName: enteredName,
                draftURL: enteredURL,
                errorMessage: error.localizedDescription
            )
        }
    }
}
