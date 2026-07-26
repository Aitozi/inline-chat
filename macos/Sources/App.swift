import AppKit
import Foundation
@preconcurrency import WebKit

private func jsonLiteral(_ value: Any?) -> String {
    guard let value else { return "null" }
    guard JSONSerialization.isValidJSONObject([value]),
          let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]),
          let text = String(data: data, encoding: .utf8) else {
        return "null"
    }
    return text
}

private func readFlag(_ args: [String], _ name: String) -> String? {
    guard let index = args.firstIndex(of: name), index + 1 < args.count else {
        return nil
    }
    return args[index + 1]
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private var window: NSWindow?
    private var webView: WKWebView?
    private let server = InlineChatServer()
    private var serverBaseURL: URL?

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        startServerAndOpenWindow()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationWillTerminate(_ notification: Notification) {
        server.stop()
    }

    private var initialRepo: String {
        readFlag(ProcessInfo.processInfo.arguments, "--repo")
            ?? ProcessInfo.processInfo.environment["INLINE_CHAT_REPO"]
            ?? ""
    }

    private func startServerAndOpenWindow() {
        let repo = initialRepo.isEmpty ? NSHomeDirectory() : initialRepo
        server.start(defaultRepo: repo) { [weak self] baseURL, error in
            DispatchQueue.main.async {
                guard let self else { return }
                if let error {
                    self.showFatalError(error.localizedDescription)
                    return
                }
                self.serverBaseURL = baseURL
                self.openWindow()
            }
        }
    }

    private func openWindow() {
        let userContent = WKUserContentController()
        userContent.add(self, name: "inlineChatDesktop")
        userContent.addUserScript(WKUserScript(
            source: Self.desktopBridgeScript,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))

        let config = WKWebViewConfiguration()
        config.userContentController = userContent
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        self.webView = webView

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1440, height: 920),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "inline-chat"
        window.minSize = NSSize(width: 1020, height: 700)
        window.contentView = webView
        window.delegate = self
        window.center()
        window.makeKeyAndOrderFront(nil)
        self.window = window

        NSApp.activate(ignoringOtherApps: true)
        webView.load(URLRequest(url: reviewURL(repo: initialRepo)))
    }

    private func reviewURL(repo: String) -> URL {
        guard let serverBaseURL,
              var components = URLComponents(url: serverBaseURL, resolvingAgainstBaseURL: false) else {
            return URL(fileURLWithPath: "/")
        }
        components.path = "/"
        components.queryItems = repo.isEmpty ? nil : [URLQueryItem(name: "repo", value: repo)]
        return components.url ?? serverBaseURL
    }

    private func loadReview() {
        let currentURL = webView?.url
        let repo = URLComponents(url: currentURL ?? URL(fileURLWithPath: "/"), resolvingAgainstBaseURL: false)?
            .queryItems?
            .first(where: { $0.name == "repo" })?
            .value ?? ""
        webView?.load(URLRequest(url: reviewURL(repo: repo)))
    }

    private func dispatchDesktopEvent(_ name: String) {
        let script = "window.__inlineChatDesktopDispatch && window.__inlineChatDesktopDispatch(\(jsonLiteral(name)));"
        webView?.evaluateJavaScript(script)
    }

    private func menuItem(_ title: String, action: Selector, keyEquivalent: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: keyEquivalent)
        item.target = self
        return item
    }

    private func buildMenu() {
        let main = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu(title: "inline-chat")
        appMenu.addItem(NSMenuItem(title: "About inline-chat", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: ""))
        appMenu.addItem(.separator())
        appMenu.addItem(NSMenuItem(title: "Quit inline-chat", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        appItem.submenu = appMenu
        main.addItem(appItem)

        let fileItem = NSMenuItem()
        let fileMenu = NSMenu(title: "File")
        fileMenu.addItem(menuItem("Open Repository...", action: #selector(openRepositoryFromMenu), keyEquivalent: "o"))
        fileMenu.addItem(.separator())
        fileMenu.addItem(menuItem("Code Review", action: #selector(openCodeReview), keyEquivalent: "1"))
        fileMenu.addItem(.separator())
        fileMenu.addItem(NSMenuItem(title: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w"))
        fileItem.submenu = fileMenu
        main.addItem(fileItem)

        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(NSMenuItem(title: "Undo", action: Selector(("undo:")), keyEquivalent: "z"))
        editMenu.addItem(NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "Z"))
        editMenu.addItem(.separator())
        editMenu.addItem(NSMenuItem(title: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x"))
        editMenu.addItem(NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c"))
        editMenu.addItem(NSMenuItem(title: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v"))
        editMenu.addItem(NSMenuItem(title: "Paste and Match Style", action: NSSelectorFromString("pasteAsPlainText:"), keyEquivalent: "V"))
        editMenu.addItem(NSMenuItem(title: "Delete", action: #selector(NSText.delete(_:)), keyEquivalent: ""))
        editMenu.addItem(.separator())
        editMenu.addItem(menuItem("Find in Code", action: #selector(findInCode), keyEquivalent: "f"))
        editMenu.addItem(.separator())
        editMenu.addItem(NSMenuItem(title: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"))
        editItem.submenu = editMenu
        main.addItem(editItem)

        let viewItem = NSMenuItem()
        let viewMenu = NSMenu(title: "View")
        viewMenu.addItem(menuItem("Reload", action: #selector(reloadWebView), keyEquivalent: "r"))
        viewMenu.addItem(menuItem("Actual Size", action: #selector(resetZoom), keyEquivalent: "0"))
        viewMenu.addItem(.separator())
        let fullScreen = NSMenuItem(title: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fullScreen.keyEquivalentModifierMask = [.command, .control]
        viewMenu.addItem(fullScreen)
        viewItem.submenu = viewMenu
        main.addItem(viewItem)

        NSApp.mainMenu = main
    }

    @objc private func openRepositoryFromMenu() {
        dispatchDesktopEvent("openRepository")
    }

    @objc private func findInCode() {
        dispatchDesktopEvent("findCode")
    }

    @objc private func openCodeReview() {
        loadReview()
    }

    @objc private func reloadWebView() {
        webView?.reload()
    }

    @objc private func resetZoom() {
        webView?.pageZoom = 1.0
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        if url.host == "127.0.0.1" || url.host == "localhost" || url.scheme == "file" {
            decisionHandler(.allow)
            return
        }
        NSWorkspace.shared.open(url)
        decisionHandler(.cancel)
    }

    private func showFatalError(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "inline-chat could not start"
        alert.informativeText = message
        alert.alertStyle = .critical
        alert.runModal()
        NSApp.terminate(nil)
    }

    private func chooseRepository(replyTo identifier: String, in webView: WKWebView) {
        let panel = NSOpenPanel()
        panel.title = "Open Repository"
        panel.prompt = "Open"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        panel.begin { response in
            let path = response == .OK ? panel.url?.path : nil
            let script = "window.__inlineChatDesktopResolve && window.__inlineChatDesktopResolve(\(jsonLiteral(identifier)), true, \(jsonLiteral(path)));"
            webView.evaluateJavaScript(script)
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let identifier = body["id"] as? String,
              let type = body["type"] as? String else {
            return
        }

        if type == "chooseRepository", let webView {
            chooseRepository(replyTo: identifier, in: webView)
            return
        }

        let text = "Unknown native command: \(type)"
        let script = "window.__inlineChatDesktopResolve && window.__inlineChatDesktopResolve(\(jsonLiteral(identifier)), false, \(jsonLiteral(text)));"
        webView?.evaluateJavaScript(script)
    }

    private static let desktopBridgeScript = """
    (() => {
      if (window.inlineChatDesktop) return;
      let nextId = 1;
      const pending = new Map();
      const listeners = { openRepository: new Set(), findCode: new Set() };
      function send(type) {
        return new Promise((resolve, reject) => {
          const id = String(nextId++);
          pending.set(id, { resolve, reject });
          window.webkit.messageHandlers.inlineChatDesktop.postMessage({ id, type });
        });
      }
      window.__inlineChatDesktopResolve = (id, ok, value) => {
        const entry = pending.get(String(id));
        if (!entry) return;
        pending.delete(String(id));
        if (ok) entry.resolve(value);
        else entry.reject(new Error(value || 'Native command failed.'));
      };
      window.__inlineChatDesktopDispatch = (type) => {
        for (const callback of listeners[type] || []) callback();
      };
      window.inlineChatDesktop = {
        chooseRepository: () => send('chooseRepository'),
        onOpenRepository(callback) {
          listeners.openRepository.add(callback);
          return () => listeners.openRepository.delete(callback);
        },
        onFindCode(callback) {
          listeners.findCode.add(callback);
          return () => listeners.findCode.delete(callback);
        },
      };
    })();
    """
}

final class InlineChatServer {
    private var process: Process?
    private var stdoutBuffer = Data()
    private var completion: ((URL?, Error?) -> Void)?
    private var completed = false
    private let lock = NSLock()

    func start(defaultRepo: String, completion: @escaping (URL?, Error?) -> Void) {
        do {
            let appRoot = try Self.resolveAppRoot()
            let node = Self.resolveNode()
            let script = appRoot.appendingPathComponent("bin/inline-chat.js")
            let process = Process()

            if node.path == "/usr/bin/env" {
                process.executableURL = node
                process.arguments = ["node", script.path, "app-server", "--repo", defaultRepo]
            } else {
                process.executableURL = node
                process.arguments = [script.path, "app-server", "--repo", defaultRepo]
            }
            process.currentDirectoryURL = appRoot
            process.environment = Self.processEnvironment(appRoot: appRoot)

            let stdoutPipe = Pipe()
            let stderrPipe = Pipe()
            process.standardOutput = stdoutPipe
            process.standardError = stderrPipe
            self.completion = completion

            stdoutPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
                self?.consumeStdout(handle.availableData)
            }
            stderrPipe.fileHandleForReading.readabilityHandler = { handle in
                let data = handle.availableData
                if !data.isEmpty, let text = String(data: data, encoding: .utf8) {
                    NSLog("inline-chat app-server: %@", text)
                }
            }
            process.terminationHandler = { [weak self] finished in
                stdoutPipe.fileHandleForReading.readabilityHandler = nil
                stderrPipe.fileHandleForReading.readabilityHandler = nil
                let error = NSError(
                    domain: "InlineChatServer",
                    code: Int(finished.terminationStatus),
                    userInfo: [
                        NSLocalizedDescriptionKey: "The inline-chat Node server exited before it was ready (status \(finished.terminationStatus))."
                    ]
                )
                self?.finish(baseURL: nil, error: error)
            }

            try process.run()
            self.process = process
        } catch {
            completion(nil, error)
        }
    }

    func stop() {
        process?.terminate()
        process = nil
    }

    private func consumeStdout(_ data: Data) {
        guard !data.isEmpty else { return }

        var readyURL: URL?
        lock.lock()
        stdoutBuffer.append(data)
        var consumedLength = 0
        var lineStart = stdoutBuffer.startIndex

        for index in stdoutBuffer.indices where stdoutBuffer[index] == 10 {
            let line = stdoutBuffer[lineStart..<index]
            readyURL = readyURL ?? readyURLFromLine(Data(line))
            consumedLength = stdoutBuffer.distance(from: stdoutBuffer.startIndex, to: stdoutBuffer.index(after: index))
            lineStart = stdoutBuffer.index(after: index)
        }

        if consumedLength > 0 {
            stdoutBuffer.removeSubrange(stdoutBuffer.startIndex..<stdoutBuffer.index(stdoutBuffer.startIndex, offsetBy: consumedLength))
        }
        lock.unlock()

        if let readyURL {
            finish(baseURL: readyURL, error: nil)
        }
    }

    private func readyURLFromLine(_ line: Data) -> URL? {
        guard let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              object["event"] as? String == "ready",
              let baseURL = object["baseUrl"] as? String else {
            return nil
        }
        return URL(string: baseURL)
    }

    private func finish(baseURL: URL?, error: Error?) {
        lock.lock()
        if completed {
            lock.unlock()
            return
        }
        completed = true
        let callback = completion
        completion = nil
        lock.unlock()
        callback?(baseURL, error)
    }

    private static func resolveAppRoot() throws -> URL {
        let fileManager = FileManager.default
        if let envRoot = ProcessInfo.processInfo.environment["INLINE_CHAT_APP_ROOT"], !envRoot.isEmpty {
            let url = URL(fileURLWithPath: envRoot)
            if isAppRoot(url) {
                return url
            }
        }

        if let bundled = Bundle.main.resourceURL?.appendingPathComponent("InlineChat"), isAppRoot(bundled) {
            return bundled
        }

        var cursor = URL(fileURLWithPath: fileManager.currentDirectoryPath)
        for _ in 0..<8 {
            if isAppRoot(cursor) {
                return cursor
            }
            cursor.deleteLastPathComponent()
        }

        throw NSError(
            domain: "InlineChatServer",
            code: 1,
            userInfo: [
                NSLocalizedDescriptionKey: "Could not find the inline-chat runtime. Set INLINE_CHAT_APP_ROOT to the repository root, or build the packaged app with macos/scripts/build-native-app.sh."
            ]
        )
    }

    private static func isAppRoot(_ url: URL) -> Bool {
        let fileManager = FileManager.default
        return fileManager.fileExists(atPath: url.appendingPathComponent("bin/inline-chat.js").path)
            && fileManager.fileExists(atPath: url.appendingPathComponent("public/index.html").path)
    }

    private static func resolveNode() -> URL {
        let fileManager = FileManager.default
        if let explicit = ProcessInfo.processInfo.environment["INLINE_CHAT_NODE"],
           !explicit.isEmpty,
           fileManager.isExecutableFile(atPath: explicit) {
            return URL(fileURLWithPath: explicit)
        }

        if let bundled = Bundle.main.resourceURL?
            .appendingPathComponent("InlineChat/node/bin/node"),
           fileManager.isExecutableFile(atPath: bundled.path) {
            return bundled
        }

        for candidate in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] where fileManager.isExecutableFile(atPath: candidate) {
            return URL(fileURLWithPath: candidate)
        }
        return URL(fileURLWithPath: "/usr/bin/env")
    }

    private static func processEnvironment(appRoot: URL) -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        let prefix = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        if let path = env["PATH"], !path.isEmpty {
            env["PATH"] = "\(prefix):\(path)"
        } else {
            env["PATH"] = prefix
        }
        env["INLINE_CHAT_APP_ROOT"] = appRoot.path
        return env
    }
}

@main
enum InlineChatApplication {
    static func main() {
        autoreleasepool {
            let app = NSApplication.shared
            let delegate = AppDelegate()
            app.delegate = delegate
            app.setActivationPolicy(.regular)
            app.run()
        }
    }
}
