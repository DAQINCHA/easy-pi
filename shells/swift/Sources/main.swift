import AppKit

// macOS 桌面壳入口：负责把 NSApplication 立起来，
// 多设备连接与多窗口生命周期管理在 AppDelegate 里。
let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
