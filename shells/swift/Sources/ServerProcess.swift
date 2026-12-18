import Foundation

enum ServerStartResult {
    case ready
    case failed(String)
}

/// 管理 `node server.js` 子进程：端口已有本服务则复用，否则拉起并在退出时 SIGTERM 回收。
final class ServerProcess {
    static let defaultPort = 30142

    let directory: URL
    let port: Int
    private(set) var didSpawn = false

    private var process: Process?
    private var pipe: Pipe?
    private var outputTail = ""
    private var finished = false
    private var completion: ((ServerStartResult) -> Void)?
    private var pollTimer: Timer?
    private var pollInFlight = false
    private var deadline = Date.distantFuture

    init(directory: URL, port: Int) {
        self.directory = directory
        self.port = port
    }

    var baseURL: URL { URL(string: "http://127.0.0.1:\(port)/")! }
    var isProcessRunning: Bool { process?.isRunning ?? false }

    func start(completion: @escaping (ServerStartResult) -> Void) {
        self.completion = completion
        finished = false
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            let ours = Self.serverAnswers(self.port)
            DispatchQueue.main.async {
                if ours { self.finish(.ready) } else { self.launch() }
            }
        }
    }

    private func launch() {
        guard let node = NodeLocator.locate() else {
            finish(.failed("没找到 node。\n装一个 Node.js 22.19 或更新版本，或者用环境变量 PI_NODE 指定路径。"))
            return
        }

        let task = Process()
        task.executableURL = URL(fileURLWithPath: node)
        task.arguments = ["server.js", "--port", "\(port)"]
        task.currentDirectoryURL = directory
        task.standardInput = FileHandle.nullDevice

        let output = Pipe()
        task.standardOutput = output
        task.standardError = output
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else { return }
            DispatchQueue.main.async { self?.consume(text) }
        }
        task.terminationHandler = { [weak self] ended in
            DispatchQueue.main.async { self?.handleExit(status: ended.terminationStatus) }
        }

        do {
            try task.run()
        } catch {
            finish(.failed("启动 node 失败：\(error.localizedDescription)"))
            return
        }

        process = task
        pipe = output
        didSpawn = true
        deadline = Date().addingTimeInterval(25)
        startPolling()
    }

    private func consume(_ text: String) {
        outputTail += text
        if outputTail.count > 8000 { outputTail = String(outputTail.suffix(4000)) }
        guard !finished else { return }
        if outputTail.contains("listening on") {
            finish(.ready)
        } else if outputTail.contains("EADDRINUSE") {
            finish(.failed("端口 \(port) 被别的程序占用了。\n先关掉它，或者设置环境变量 PORT 换一个端口。\n\n\(tail())"))
        }
    }

    private func startPolling() {
        pollTimer?.invalidate()
        let timer = Timer(timeInterval: 0.4, repeats: true) { [weak self] _ in
            guard let self, !self.finished else { return }
            if Date() >= self.deadline {
                self.finish(.failed("等了 25 秒服务还没起来。\n\(self.tail())"))
                return
            }
            guard !self.pollInFlight else { return }
            self.pollInFlight = true
            DispatchQueue.global(qos: .utility).async {
                let ok = Self.serverAnswers(self.port)
                DispatchQueue.main.async {
                    self.pollInFlight = false
                    if ok { self.finish(.ready) }
                }
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        pollTimer = timer
    }

    private func handleExit(status: Int32) {
        guard !finished else { return }
        finish(.failed("pi 服务退出了（状态 \(status)）。\n\(tail())"))
    }

    private func tail() -> String {
        let trimmed = outputTail.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "（服务没有输出任何内容）" : String(trimmed.suffix(800))
    }

    private func finish(_ result: ServerStartResult) {
        guard !finished else { return }
        finished = true
        pollTimer?.invalidate()
        pollTimer = nil
        let callback = completion
        completion = nil
        callback?(result)
    }

    func stopAndWait(timeout: TimeInterval = 8) {
        pollTimer?.invalidate()
        pollTimer = nil
        pipe?.fileHandleForReading.readabilityHandler = nil
        guard let process, didSpawn, process.isRunning else { return }
        process.terminate()
        let limit = Date().addingTimeInterval(timeout)
        while process.isRunning && Date() < limit { usleep(100_000) }
        if process.isRunning { kill(process.processIdentifier, SIGKILL) }
    }

    private static func serverAnswers(_ port: Int) -> Bool {
        var ours = false
        let semaphore = DispatchSemaphore(value: 0)
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 1.5
        config.waitsForConnectivity = false
        let session = URLSession(configuration: config)
        session.dataTask(with: URL(string: "http://127.0.0.1:\(port)/")!) { data, _, _ in
            if let data, let text = String(data: data, encoding: .utf8) {
                ours = text.contains("Easy-Pi WebUI")
            }
            semaphore.signal()
        }.resume()
        _ = semaphore.wait(timeout: .now() + 3)
        session.invalidateAndCancel()
        return ours
    }
}
