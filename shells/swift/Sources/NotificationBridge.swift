import AppKit
import Foundation
import UserNotifications
import WebKit

/// 为 WKWebView 注入多窗口 `window.Notification` 替身，转发给 UNUserNotificationCenter。
final class NotificationBridge: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationBridge()
    static let messageName = "shellNotify"

    private final class WindowEntry {
        weak var webView: WKWebView?
        let hostNameProvider: () -> String?
        let activate: () -> Void

        init(webView: WKWebView, hostNameProvider: @escaping () -> String?, activate: @escaping () -> Void) {
            self.webView = webView
            self.hostNameProvider = hostNameProvider
            self.activate = activate
        }
    }

    private var windows: [String: WindowEntry] = [:]
    private static var available: Bool { Bundle.main.bundleIdentifier != nil }

    func install() {
        guard Self.available else { return }
        UNUserNotificationCenter.current().delegate = self
    }

    func register(windowId: String, webView: WKWebView, hostNameProvider: @escaping () -> String?, activate: @escaping () -> Void) {
        windows[windowId] = WindowEntry(webView: webView, hostNameProvider: hostNameProvider, activate: activate)
    }

    func unregister(windowId: String) {
        windows.removeValue(forKey: windowId)
    }

    func makeMessageHandler(windowId: String) -> WKScriptMessageHandler {
        NotificationWindowHandler(windowId: windowId, bridge: self)
    }

    func currentPermission() -> String {
        guard Self.available else { return "default" }
        let box = LockedValue<String>("default")
        let semaphore = DispatchSemaphore(value: 0)
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let s = settings.authorizationStatus
            box.value = (s == .authorized || s == .provisional) ? "granted" : (s == .denied ? "denied" : "default")
            semaphore.signal()
        }
        if semaphore.wait(timeout: .now() + .milliseconds(400)) == .timedOut {
            NSLog("[easy-pi-shell] 查询通知授权超时，按「尚未授权」处理")
        }
        return box.value
    }

    func userScript(permission: String) -> WKUserScript {
        let source = """
        (function () {
          var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(Self.messageName);
          if (!handler) return;
          var permission = \(jsLiteral(permission)), pending = Object.create(null), seq = 0;
          window.__easyPiNotify = {
            resolve: function (id, value) {
              permission = value;
              var done = pending[id]; delete pending[id];
              if (done) done(value);
            }
          };
          function ShellNotification(title, options) {
            if (!(this instanceof ShellNotification)) return new ShellNotification(title, options);
            options = options || {};
            this.title = String(title == null ? "" : title);
            this.body = String(options.body == null ? "" : options.body);
            this.tag = String(options.tag == null ? "" : options.tag);
            handler.postMessage({ type: "show", title: this.title, body: this.body, tag: this.tag });
          }
          ShellNotification.prototype.close = function () {};
          Object.defineProperty(ShellNotification, "permission", { configurable: true, get: function () { return permission; } });
          ShellNotification.requestPermission = function (callback) {
            var id = ++seq;
            var promise = new Promise(function (resolve) { pending[id] = resolve; handler.postMessage({ type: "request", id: id }); });
            if (typeof callback === "function") promise.then(callback);
            return promise;
          };
          try { Object.defineProperty(window, "Notification", { configurable: true, writable: true, value: ShellNotification }); }
          catch (e) { window.Notification = ShellNotification; }
          if (typeof ServiceWorkerContainer !== "undefined" && ServiceWorkerContainer.prototype) {
            ServiceWorkerContainer.prototype.getRegistration = function () { return Promise.resolve(undefined); };
          }
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    fileprivate func handleMessage(windowId: String, message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "request":
            let id = (body["id"] as? NSNumber)?.intValue ?? 0
            guard Self.available else { resolve(windowId: windowId, id: id, permission: "denied"); return }
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { [weak self] granted, error in
                if let error { NSLog("[easy-pi-shell] 通知授权失败：%@", error.localizedDescription) }
                self?.resolve(windowId: windowId, id: id, permission: granted ? "granted" : "denied")
            }
        case "show":
            guard Self.available else { return }
            let rawTitle = body["title"] as? String ?? "pi 已完成"
            let hostLabel = windows[windowId]?.hostNameProvider()
            let content = UNMutableNotificationContent()
            content.title = (hostLabel?.isEmpty == false) ? "[\(hostLabel!)] \(rawTitle)" : rawTitle
            content.body = body["body"] as? String ?? ""
            content.sound = .default
            content.userInfo = ["windowId": windowId]
            let tag = (body["tag"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let identifier = tag.isEmpty ? UUID().uuidString : "\(windowId)-\(tag)"
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil)) { error in
                if let error { NSLog("[easy-pi-shell] 通知发送失败：%@", error.localizedDescription) }
            }
        default:
            break
        }
    }

    private func resolve(windowId: String, id: Int, permission: String) {
        DispatchQueue.main.async { [weak self] in
            let js = "window.__easyPiNotify && window.__easyPiNotify.resolve(\(id), \(jsLiteral(permission)))"
            self?.windows[windowId]?.webView?.evaluateJavaScript(js)
        }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let targetId = response.notification.request.content.userInfo["windowId"] as? String
        DispatchQueue.main.async { [weak self] in
            NSApp.activate(ignoringOtherApps: true)
            if let targetId, let entry = self?.windows[targetId] {
                entry.activate()
            } else {
                self?.windows.values.first?.activate()
            }
            completionHandler()
        }
    }
}

private final class NotificationWindowHandler: NSObject, WKScriptMessageHandler {
    private let windowId: String
    private weak var bridge: NotificationBridge?

    init(windowId: String, bridge: NotificationBridge) {
        self.windowId = windowId
        self.bridge = bridge
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        bridge?.handleMessage(windowId: windowId, message: message)
    }
}

private final class LockedValue<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var storage: T

    init(_ value: T) { storage = value }

    var value: T {
        get { lock.lock(); defer { lock.unlock() }; return storage }
        set { lock.lock(); storage = newValue; lock.unlock() }
    }
}
