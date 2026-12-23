// 任务通知适配自 codex-webui。
// MIT License
//
// Copyright (c) 2026 lezi-fun
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

import AppKit
import UserNotifications
import WebKit

/// 系统授权属于 App，通知开关、提示音和点击后的会话跳转仍由各设备的网页管理。
final class NotificationBridge: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationBridge()
    static let messageName = "shellNotify"

    private struct WindowEntry {
        weak var webView: WKWebView?
        let isAppURL: (URL) -> Bool
        let hostNameProvider: () -> String?
        let activate: () -> Void
    }

    private var windows: [String: WindowEntry] = [:]

    func install() {
        guard Bundle.main.bundleIdentifier != nil else { return }
        UNUserNotificationCenter.current().delegate = self
    }

    func register(windowId: String, webView: WKWebView, isAppURL: @escaping (URL) -> Bool,
                  hostNameProvider: @escaping () -> String?, activate: @escaping () -> Void) {
        windows[windowId] = WindowEntry(webView: webView, isAppURL: isAppURL,
                                       hostNameProvider: hostNameProvider, activate: activate)
    }

    func unregister(windowId: String) {
        windows.removeValue(forKey: windowId)
    }

    @MainActor
    func makeMessageHandler(windowId: String) -> WKScriptMessageHandlerWithReply {
        NotificationWindowHandler(windowId: windowId)
    }

    @MainActor
    func userScript() -> WKUserScript {
        let source = """
        (() => {
          const channel = window.webkit?.messageHandlers?.\(Self.messageName);
          if (!channel || !['http:', 'https:'].includes(location.protocol)) return;
          let permission = 'default', revision = 0;
          const notices = new Map();
          async function refresh() {
            const request = ++revision;
            const value = await channel.postMessage({type:'status'}).catch(() => 'denied');
            if (request !== revision || permission === value) return;
            permission = value;
            window.dispatchEvent(new Event('easy-pi-shell-permission'));
          }
          class ShellNotification {
            static get easyPiShell() { return true; }
            static get permission() { return permission; }
            static async requestPermission() {
              ++revision;
              permission = await channel.postMessage({type:'request'}).catch(() => 'denied');
              return permission;
            }
            constructor(title, options = {}) {
              if (permission !== 'granted') throw new Error('通知未授权');
              channel.postMessage({type:'show', title:String(title), body:String(options.body || '')})
                .then(id => {
                  this.id = id;
                  notices.set(id, this);
                  if (notices.size > 64) notices.delete(notices.keys().next().value);
                }).catch(() => this.onerror?.());
            }
            close() { notices.delete(this.id); }
          }
          Object.defineProperty(window, 'Notification', {value:ShellNotification});
          Object.defineProperty(window, '__easyPiNotificationClick', {value(id) {
            const notice = notices.get(id);
            if (!notice) return false;
            notices.delete(id);
            notice.onclick?.();
            return true;
          }});
          window.addEventListener('focus', refresh);
          window.addEventListener('pageshow', refresh);
          window.addEventListener('pagehide', () => notices.clear());
          refresh();
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    @MainActor
    fileprivate func handle(windowId: String, message: WKScriptMessage,
                            reply: @escaping (Any?, String?) -> Void) {
        guard Bundle.main.bundleIdentifier != nil, message.frameInfo.isMainFrame,
              let entry = windows[windowId], let view = entry.webView, message.webView === view,
              let url = view.url, entry.isAppURL(url),
              let source = message.frameInfo.request.url, entry.isAppURL(source),
              let body = message.body as? [String: Any], let type = body["type"] as? String else {
            reply(nil, "无效通知来源")
            return
        }
        let center = UNUserNotificationCenter.current()
        switch type {
        case "status":
            center.getNotificationSettings { settings in
                let permission: String
                switch settings.authorizationStatus {
                case .authorized, .provisional: permission = "granted"
                case .notDetermined: permission = "default"
                default: permission = "denied"
                }
                DispatchQueue.main.async { reply(permission, nil) }
            }
        case "request":
            center.requestAuthorization(options: [.alert]) { granted, _ in
                DispatchQueue.main.async { reply(granted ? "granted" : "denied", nil) }
            }
        case "show":
            let content = UNMutableNotificationContent()
            let title = body["title"] as? String ?? "任务完成"
            content.title = entry.hostNameProvider().map { "[\($0)] \(title)" } ?? title
            content.body = body["body"] as? String ?? ""
            content.userInfo = ["windowId": windowId]
            // 只传随机编号。切换设备或刷新后，原网页的回调表已经失效。
            let id = UUID().uuidString
            center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil)) { error in
                DispatchQueue.main.async {
                    if error == nil { reply(id, nil) }
                    else { reply(nil, "系统通知发送失败") }
                }
            }
        default:
            reply(nil, "无效通知请求")
        }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let request = response.notification.request
        let id = request.identifier
        let target = request.content.userInfo["windowId"] as? String
        DispatchQueue.main.async { [weak self] in
            defer { completionHandler() }
            guard let target, let entry = self?.windows[target], let view = entry.webView,
                  let url = view.url, entry.isAppURL(url) else { return }
            view.evaluateJavaScript("window.__easyPiNotificationClick?.(\(jsLiteral(id)))") { handled, _ in
                guard handled as? Bool == true else { return }
                NSApp.activate(ignoringOtherApps: true)
                entry.activate()
            }
        }
    }
}

@MainActor
private final class NotificationWindowHandler: NSObject, WKScriptMessageHandlerWithReply {
    let windowId: String

    init(windowId: String) {
        self.windowId = windowId
    }

    @MainActor
    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        NotificationBridge.shared.handle(windowId: windowId, message: message, reply: replyHandler)
    }
}
