import Combine
import SwiftUI
import WebKit

/// One Gunk server: its dashboard, or why it couldn't load; and a sheet for a page the dashboard opens in a new window.
struct Instance: View {
    let origin: URL
    let shell: Shell
    @State private var failure: String?
    @State private var linkError: String?
    @State private var popup: Popup?
    @State private var popupFailure: String?

    var body: some View {
        if let failure {
            ContentUnavailableView {
                Label("Couldn’t open Gunk", systemImage: "network.slash")
            } description: {
                Text(origin.address + "\n" + failure)
            } actions: {
                Button("Retry") { self.failure = nil }
                    .buttonStyle(.borderedProminent)
                Button("Change Address") { shell.showAddresses() }
            }
            .onAppear {
                shell.dark = nil
                // The page's sheet went with the page: not to come back over a new one on Retry.
                popup = nil
                shell.popupClosed()
            }
        } else {
            // Edge to edge: the page pads itself with env(safe-area-inset-*) (viewport-fit=cover), and follows the
            // visual viewport above the keyboard, so SwiftUI keeps no safe area or keyboard inset of its own.
            Page(origin: origin,
                 sheetOpen: popup != nil,
                 dark: { shell.dark = $0 },
                 linkFailed: { linkError = $0 },
                 failed: { failure = $0 },
                 opened: { opened in
                     popupFailure = nil
                     popup = opened
                     shell.closePopup = { popup = nil }
                 },
                 closed: { popup = nil },
                 popupFailed: { popupFailure = $0 })
            .ignoresSafeArea()
            .alert("Couldn’t open link", isPresented: linkAlert(inSheet: false)) {
                Button("OK", role: .cancel) {}
            } message: { Text(linkError ?? "") }
            .sheet(item: $popup, onDismiss: {
                popupFailure = nil
                shell.popupClosed()
            }) { popup in popupSheet(popup) }
        }
    }

    // A new window of the dashboard's, as a browser's new tab: Done closes it, the page beneath as it was.
    private func popupSheet(_ popup: Popup) -> some View {
        NavigationStack {
            Group {
                if let popupFailure {
                    ContentUnavailableView("Couldn’t open page", systemImage: "network.slash", description: Text(popupFailure))
                } else {
                    // Within the safe area: the sheet may show an artifact, which needn't pad for the home indicator.
                    WebViewHost(view: popup.view)
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // Where an app can be added to the Home Screen, or run on its own.
                ToolbarItem(placement: .topBarLeading) { OpenInBrowser(popup: popup, open: openInBrowser) }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { self.popup = nil } }
            }
        }
        .alert("Couldn’t open link", isPresented: linkAlert(inSheet: true)) {
            Button("OK", role: .cancel) {}
        } message: { Text(linkError ?? "") }
    }

    // One alert, shown from the sheet while there is one, else from the page.
    private func linkAlert(inSheet: Bool) -> Binding<Bool> {
        Binding(get: { linkError != nil && (popup != nil) == inSheet }, set: { if !$0 { linkError = nil } })
    }

    private func openInBrowser(_ url: URL) {
        UIApplication.shared.open(url) { opened in
            if !opened { linkError = "iOS couldn’t open this page." }
        }
    }
}

/// A page the dashboard opened in a new window: a second web view, made by WebKit's configuration for it,
/// so it shares the first one's cookies and rules.
struct Popup: Identifiable {
    let id = UUID()
    let view: WKWebView
    /// The address the dashboard opened, before any redirect: for a Home Screen app, its private relaunch page
    /// (/_/open/…), which the browser opens under its own session, not the capability it redirects to here.
    /// Nil for a blank window the dashboard then pointed at a page itself.
    let opened: URL?
}

/// Hands the sheet's page to the browser: the address the dashboard opened, else the page's own once it has a web
/// one. Disabled until there is one (a blank window the dashboard hasn't pointed anywhere yet).
private struct OpenInBrowser: View {
    let popup: Popup
    let open: (URL) -> Void
    @State private var current: URL?

    private var url: URL? {
        guard let url = popup.opened ?? current, let scheme = url.scheme?.lowercased(),
              ["http", "https"].contains(scheme) else { return nil }
        return url
    }

    var body: some View {
        Button { if let url = url { open(url) } } label: { Label("Open in Browser", systemImage: "safari") }
            .disabled(url == nil)
            .onReceive(popup.view.publisher(for: \.url)) { current = $0 }
    }
}

/// Shows a web view made elsewhere: the popup's, which WebKit asked for.
private struct WebViewHost: UIViewRepresentable {
    let view: WKWebView
    func makeUIView(context: Context) -> WKWebView { view }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

/// What the server's GET /api/auth/providers says that the app needs.
private struct Providers: Decodable {
    let githubAuthorizeUrl: String?
}

/// Calls a WebKit completion handler exactly once: with the answer, or with the fallback if it goes unanswered
/// (the alert never shown, or gone), as WebKit requires.
private final class Reply<Value> {
    private var handler: ((Value) -> Void)?
    private let fallback: Value

    init(_ fallback: Value, _ handler: @escaping (Value) -> Void) {
        self.fallback = fallback
        self.handler = handler
    }

    func send(_ value: Value) {
        handler?(value)
        handler = nil
    }

    deinit { handler?(fallback) }
}

private struct Page: UIViewRepresentable {
    let origin: URL
    let sheetOpen: Bool
    let dark: (Bool?) -> Void
    let linkFailed: (String) -> Void
    let failed: (String) -> Void
    let opened: (Popup) -> Void
    let closed: () -> Void
    let popupFailed: (String) -> Void

    /// The app's root document: the dashboard, at /_/ (/ is the server's own landing page).
    private var home: URL { URL(string: "_/", relativeTo: origin)?.absoluteURL ?? origin }

    func makeCoordinator() -> Coordinator { Coordinator(page: self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.addUserScript(WKUserScript(
            source: hostScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let view = WKWebView(frame: .zero, configuration: configuration)
        context.coordinator.prepare(view)
        context.coordinator.attach(view)
        view.load(URLRequest(url: home))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        if !sheetOpen { context.coordinator.sheetClosed() }
    }

    // Marks the dashboard's own documents <html data-host="ios">: styles.css fits them to the screen by it, as it does an
    // installed web app by display-mode: standalone, which never matches in a web view. Not an artifact's document
    // (sandboxed, so an opaque origin, and under /c/ or /s/), nor GitHub's. Main frames only: no bridge, just a mark.
    private var hostScript: String {
        """
        if (location.protocol === "https:" && location.host === "\(origin.address)" && self.origin === location.origin &&
            (location.pathname === "/_" || location.pathname.startsWith("/_/"))) {
          document.documentElement.dataset.host = "ios";
        }
        """
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private let page: Page
        /// The page's web view, and the sheet's while there is one (held until `sheetClosed`, so it's known to be gone).
        private weak var view: WKWebView?
        private var popup: WKWebView?
        private var ground: NSKeyValueObservation?
        /// GitHub's authorize endpoint, from the server's own /api/auth/providers (GITHUB_BASE_URL): the one provider a
        /// sign-in may go to. Nil until fetched, or with no GitHub sign-in; then a sign-in is refused.
        private var authorize: URL?
        /// GitHub sign-ins under way, by web view: see `continuesSignIn`.
        private var signIns: [ObjectIdentifier: SignIn] = [:]
        private enum SignIn {
            /// Heading for /api/auth/github from the dashboard: the next stop may be the authorize endpoint.
            case starting
            /// On the provider's origin, until back on the server.
            case onProvider
        }
        /// Web views whose main-frame navigation under way an artifact started: see `isArtifact`.
        private var fromArtifact: Set<ObjectIdentifier> = []
        /// When each web view's process was last started again: see `webViewWebContentProcessDidTerminate`.
        private var restarts: [ObjectIdentifier: Date] = [:]
        /// Web views whose process ended while the app was in the background, to start again once it's in front.
        private var ended: Set<ObjectIdentifier> = []

        init(page: Page) {
            self.page = page
            super.init()
            NotificationCenter.default.addObserver(self, selector: #selector(enteredForeground),
                                                   name: UIApplication.willEnterForegroundNotification, object: nil)
        }

        // The same for the page's web view and the sheet's.
        func prepare(_ view: WKWebView) {
            // No automatic insets: env(safe-area-inset-*) reports the real ones and the page applies them once.
            view.scrollView.contentInsetAdjustmentBehavior = .never
            view.scrollView.keyboardDismissMode = .interactive
            // No top edge effect: on iOS 26+ the scroll view would blur and darken the page under the status bar by
            // itself. The page draws its own top: its bar reaches up behind the status bar (styles.css, data-host).
            if #available(iOS 26.0, *) { view.scrollView.topEdgeEffect.isHidden = true }
            // Swipe back: off GitHub's sign-in pages, or out of a page the dashboard went to.
            view.allowsBackForwardNavigationGestures = true
            // Before the first paint, the system's ground rather than white.
            view.isOpaque = false
            view.backgroundColor = .systemBackground
            #if DEBUG
            view.isInspectable = true // Safari → Develop, on a Mac
            #endif
            view.uiDelegate = self
            view.navigationDelegate = self
        }

        // The page's ground sets the status bar's style: its theme-color, index.html's light and dark metas, which
        // follow the system's scheme as the page does, or the theme the user chose in Settings (lib/appearance.ts
        // points both metas at it). None yet: the system's style.
        func attach(_ view: WKWebView) {
            self.view = view
            ground = view.observe(\.themeColor, options: [.initial, .new]) { [weak self] view, _ in
                var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
                let known = view.themeColor?.resolvedColor(with: view.traitCollection)
                    .getRed(&red, green: &green, blue: &blue, alpha: &alpha) ?? false
                let dark: Bool? = known ? 0.2126 * red + 0.7152 * green + 0.0722 * blue < 0.5 : nil
                DispatchQueue.main.async { self?.page.dark(dark) }
            }
            fetchSignInProvider()
        }

        // HTTPS on `origin`'s host and port: the server's own origin, or the sign-in provider's.
        private func isOrigin(_ origin: URL?, scheme: String?, host: String?, port: Int?) -> Bool {
            guard let origin, let expected = origin.host?.lowercased() else { return false }
            return scheme?.lowercased() == "https" && host?.lowercased() == expected && (port ?? 443) == (origin.port ?? 443)
        }

        private func isSameOrigin(_ url: URL?) -> Bool {
            isOrigin(page.origin, scheme: url?.scheme, host: url?.host, port: url?.port)
        }

        private func isProvider(_ url: URL?) -> Bool {
            url?.user == nil && url?.password == nil &&
                isOrigin(authorize, scheme: url?.scheme, host: url?.host, port: url?.port)
        }

        private func isDashboardPath(_ url: URL?) -> Bool {
            let path = url?.path ?? ""
            return path == "/_" || path.hasPrefix("/_/")
        }

        // A document of the dashboard's, the only kind that opens a sheet or starts a sign-in: a main frame with the
        // server's own security origin (an artifact's is opaque, even at the same address, as the server sandboxes every
        // artifact response), under /_/ (artifacts are served under /c/ and /s/).
        private func isDashboard(_ frame: WKFrameInfo) -> Bool {
            let security = frame.securityOrigin
            return frame.isMainFrame && isSameOrigin(frame.request.url) && isDashboardPath(frame.request.url) &&
                isOrigin(page.origin, scheme: security.protocol, host: security.host,
                         port: security.port == 0 ? nil : security.port)
        }

        // A document an artifact runs: one with an opaque security origin (no host), or one under /c/ or /s/ on the
        // server. It may go anywhere on the server but into the signed-in dashboard (/_/), as the page or the sheet's.
        private func isArtifact(_ frame: WKFrameInfo) -> Bool {
            let path = frame.request.url?.path ?? ""
            return frame.securityOrigin.host.isEmpty ||
                (isSameOrigin(frame.request.url) && (path.hasPrefix("/c/") || path.hasPrefix("/s/")))
        }

        // The provider's authorize endpoint, from the server itself: never from a URL a page or redirect offers.
        private func fetchSignInProvider() {
            guard let url = URL(string: "api/auth/providers", relativeTo: page.origin)?.absoluteURL else { return }
            var request = URLRequest(url: url)
            request.httpShouldHandleCookies = false
            Task { [request] in
                guard let result = try? await URLSession.shared.data(for: request),
                      let http = result.1 as? HTTPURLResponse, http.statusCode == 200, self.isSameOrigin(http.url),
                      let providers = try? JSONDecoder().decode(Providers.self, from: result.0),
                      let authorize = providers.githubAuthorizeUrl.flatMap({ URL(string: $0) }),
                      authorize.scheme?.lowercased() == "https", authorize.host != nil,
                      authorize.user == nil, authorize.password == nil else { return }
                self.authorize = authorize
            }
        }

        // GitHub sign-in (oauth.ts) runs in the page, so its session cookie lands in this web view's store
        // (ASWebAuthenticationSession has a store of its own): the server's /api/auth/github redirects to GitHub's
        // authorize page, GitHub's own pages follow (sign-in, two-factor, authorize), and GitHub redirects back to
        // /api/auth/github/callback. That round trip is the only one a main frame makes off the server: it is armed only
        // by a dashboard document going to /api/auth/github; its first stop off the server must be the authorize endpoint
        // the server itself names (origin, port and path); it stays on that origin; and it ends on any return to the
        // server, or when a load fails with no provider page showing. A response is checked by origin only: WebKit may
        // show it without asking about the redirects before it, and GitHub's sign-in page isn't the authorize path.
        private func continuesSignIn(at url: URL?, in key: ObjectIdentifier, isResponse: Bool) -> Bool {
            switch signIns[key] {
            case .starting?:
                guard isProvider(url), isResponse || url?.path == authorize?.path else { return false }
                signIns[key] = .onProvider
                return true
            case .onProvider?:
                return isProvider(url)
            case nil:
                return false
            }
        }

        // A main-frame load ended (finished or failed): an artifact's is over, and so is a sign-in, unless the page
        // still shows the provider's pages (a sign-in goes on from one of them).
        private func navigationEnded(in webView: WKWebView) {
            let key = ObjectIdentifier(webView)
            fromArtifact.remove(key)
            if case .onProvider? = signIns[key], isProvider(webView.url) { return }
            signIns[key] = nil
        }

        // Hands a web link the user tapped to iOS, from the dashboard, an artifact or GitHub's pages; anything else
        // is refused. WebKit opens a new window only on a tap (javaScriptCanOpenWindowsAutomatically is off), so a
        // page can't send anyone anywhere by itself, and only http(s) leaves: no other app's scheme.
        private func openLink(_ action: WKNavigationAction, in webView: WKWebView) {
            guard action.navigationType == .linkActivated || action.targetFrame == nil,
                  let url = action.request.url, let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
                  url.host != nil, url.user == nil, url.password == nil else {
                NSLog("Gunk: blocked navigation")
                // Nothing loaded yet: the address itself redirected away.
                if webView === view && webView.url == nil { fail(webView, "The address redirects outside this server.") }
                else { page.linkFailed("Only web links you tap can open outside Gunk.") }
                return
            }
            UIApplication.shared.open(url) { opened in
                if !opened {
                    NSLog("Gunk: iOS couldn’t open the link")
                    self.page.linkFailed("iOS couldn’t open this link.")
                }
            }
        }

        private func fail(_ webView: WKWebView, _ message: String) {
            NSLog("Gunk: %@", message)
            if webView === view { page.failed(message) } else if webView === popup { page.popupFailed(message) }
        }

        // New windows. The dashboard's open on this server in a sheet over it, as a new tab would: an app it opens
        // (`/c/…`), a file, sign-in again with edits unsaved beneath. Any other, from an artifact or GitHub, goes to iOS.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            let url = action.request.url
            // window.open("about:blank") first, then its location: the dashboard's way past popup blockers.
            let onServer = url == nil || url?.absoluteString == "about:blank" || isSameOrigin(url)
            guard onServer, isDashboard(action.sourceFrame) else {
                openLink(action, in: webView)
                return nil
            }
            // One sheet at a time: from the sheet, the page goes to the new one itself. With no window, the
            // dashboard goes there in place.
            guard webView === view, popup == nil else {
                if isSameOrigin(url) { webView.load(action.request) }
                return nil
            }
            let popup = WKWebView(frame: .zero, configuration: configuration)
            prepare(popup)
            self.popup = popup
            page.opened(Popup(view: popup, opened: isSameOrigin(url) ? url : nil))
            return popup
        }

        func webViewDidClose(_ webView: WKWebView) {
            if webView === popup { page.closed() }
        }

        // The sheet is gone (Done, a swipe, window.close()): forget its web view, and what it was doing.
        func sheetClosed() {
            guard let popup else { return }
            let key = ObjectIdentifier(popup)
            signIns[key] = nil
            fromArtifact.remove(key)
            restarts[key] = nil
            ended.remove(key)
            self.popup = nil
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            // New windows go through the UI delegate. Leave embedded frames alone: an artifact stays in its frame (the
            // sandbox has no allow-top-navigation), and the dashboard's own previews are its business.
            guard action.targetFrame?.isMainFrame == true, let url = action.request.url,
                  url.absoluteString != "about:blank" else {
                decisionHandler(.allow)
                return
            }
            let key = ObjectIdentifier(webView)
            // Optional, whatever WebKit's header says: there is no source frame for the app's own loads.
            let source = action.sourceFrame as WKFrameInfo?
            var byArtifact = false
            // The app's own first load comes from the web view's empty main frame (about:blank, an opaque origin) before
            // there is any history: that's not an artifact.
            let firstLoad = source?.isMainFrame == true && source?.webView === webView &&
                webView.backForwardList.currentItem == nil
            if let source, !firstLoad, action.navigationType != .backForward, action.navigationType != .reload {
                byArtifact = isArtifact(source)
            }
            if byArtifact { fromArtifact.insert(key) } else { fromArtifact.remove(key) }

            if isSameOrigin(url) {
                // On the server: any sign-in is over, and the dashboard may start one.
                signIns[key] = nil
                if byArtifact && isDashboardPath(url) {
                    decisionHandler(.cancel)
                    page.linkFailed("Apps can’t open Gunk’s own pages.")
                    return
                }
                if url.path == "/api/auth/github", let source, isDashboard(source) {
                    guard authorize != nil else {
                        fetchSignInProvider()
                        decisionHandler(.cancel)
                        page.linkFailed("Couldn’t get this server’s GitHub sign-in settings. Try again.")
                        return
                    }
                    signIns[key] = .starting
                }
                decisionHandler(.allow)
            } else if continuesSignIn(at: url, in: key, isResponse: false) {
                decisionHandler(.allow)
            } else {
                signIns[key] = nil
                decisionHandler(.cancel)
                openLink(action, in: webView)
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            guard response.isForMainFrame, let http = response.response as? HTTPURLResponse else {
                decisionHandler(.allow)
                return
            }
            let key = ObjectIdentifier(webView)
            if isSameOrigin(http.url) {
                signIns[key] = nil
                if fromArtifact.contains(key) && isDashboardPath(http.url) {
                    // An artifact's navigation a redirect took into the dashboard.
                    decisionHandler(.cancel)
                    page.linkFailed("Apps can’t open Gunk’s own pages.")
                } else if webView === view && webView.backForwardList.currentItem == nil && http.statusCode >= 400 {
                    // The app itself not coming up: the first load of /_/ (and its redirects). Later, the server's own
                    // error page shows, with a way back: a sign-in that failed, a removed app, a link no longer shared.
                    decisionHandler(.cancel)
                    fail(webView, "Unexpected response: HTTP \(http.statusCode).")
                } else {
                    decisionHandler(.allow)
                }
            } else if continuesSignIn(at: http.url, in: key, isResponse: true) {
                // GitHub's pages, whatever their status: they have a way back.
                decisionHandler(.allow)
            } else {
                signIns[key] = nil
                decisionHandler(.cancel)
                fail(webView, "Unexpected response from outside this server.")
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            navigationEnded(in: webView)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            navigationEnded(in: webView)
            report(error, in: webView)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            navigationEnded(in: webView)
            report(error, in: webView)
        }

        // Not a load we stopped ourselves: cancelled, or interrupted by a policy above (which said why).
        private func report(_ error: Error, in webView: WKWebView) {
            let ns = error as NSError
            if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
            if ns.domain == "WebKitErrorDomain" && ns.code == 102 { return }
            fail(webView, ns.localizedDescription)
        }

        // iOS ends a web view's process when it needs the memory, mostly while the app is in the background: start it
        // again on the page it showed, as Safari does, once the app is in front (in the background it would only be
        // ended again). Only if the last restart was a while ago, so a page that brings its process down each time it
        // loads ends on the error, with Retry, rather than in a loop.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            let key = ObjectIdentifier(webView)
            signIns[key] = nil
            fromArtifact.remove(key)
            if UIApplication.shared.applicationState == .background {
                NSLog("Gunk: web view process ended in the background")
                ended.insert(key)
                return
            }
            restart(webView)
        }

        private func restart(_ webView: WKWebView) {
            let key = ObjectIdentifier(webView)
            let now = Date()
            guard webView.url != nil || webView === view,
                  restarts[key].map({ now.timeIntervalSince($0) >= 30 }) ?? true else {
                fail(webView, "The web view stopped running.")
                return
            }
            restarts[key] = now
            NSLog("Gunk: web view process ended; reloading")
            if webView.url != nil { webView.reload() } else { webView.load(URLRequest(url: page.home)) }
        }

        // Back in front: start again the web views whose process ended meanwhile.
        @objc private func enteredForeground() {
            let views = [view, popup].compactMap { $0 }.filter { ended.contains(ObjectIdentifier($0)) }
            ended.removeAll()
            for webView in views { restart(webView) }
        }

        // JavaScript's alert, confirm and prompt, over whatever is on screen: titled with the asking document's host, or
        // "This page" for an artifact's (an opaque origin), so no page passes its words off as the app's.
        private func dialog(_ message: String, from frame: WKFrameInfo) -> UIAlertController {
            let host = frame.securityOrigin.host
            return UIAlertController(title: host.isEmpty ? "This page says" : "\(host) says", message: message,
                                     preferredStyle: .alert)
        }

        // Unshown (no window, or another presentation under way), the alert goes, and its Reply answers the fallback.
        private func present(_ alert: UIAlertController, over webView: WKWebView) {
            var top = webView.window?.rootViewController
            while let presented = top?.presentedViewController { top = presented }
            top?.present(alert, animated: true)
        }

        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            let reply = Reply<Void>((), { _ in completionHandler() })
            let alert = dialog(message, from: frame)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in reply.send(()) })
            present(alert, over: webView)
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            let reply = Reply<Bool>(false, completionHandler)
            let alert = dialog(message, from: frame)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in reply.send(false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in reply.send(true) })
            present(alert, over: webView)
        }

        func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
            let reply = Reply<String?>(nil, completionHandler)
            let alert = dialog(prompt, from: frame)
            alert.addTextField { $0.text = defaultText }
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in reply.send(nil) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { [weak alert] _ in
                reply.send(alert?.textFields?.first?.text ?? "")
            })
            present(alert, over: webView)
        }
    }
}
