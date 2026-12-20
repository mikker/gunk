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
                Button("Change Address") { shell.showsAddresses = true }
            }
            .onAppear { shell.dark = nil }
        } else {
            // Edge to edge: the page pads itself with env(safe-area-inset-*) (viewport-fit=cover), and follows the
            // visual viewport above the keyboard, so SwiftUI keeps no safe area or keyboard inset of its own.
            Page(origin: origin,
                 dark: { shell.dark = $0 },
                 linkFailed: { linkError = $0 },
                 failed: { message in
                     NSLog("Gunk: %@", message)
                     failure = message
                 },
                 opened: { view in
                     popupFailure = nil
                     popup = Popup(view: view)
                 },
                 closed: { popup = nil },
                 popupFailed: { message in
                     NSLog("Gunk: %@", message)
                     popupFailure = message
                 })
            .ignoresSafeArea()
            .alert("Couldn’t open link", isPresented: linkAlert(inSheet: false)) {
                Button("OK", role: .cancel) {}
            } message: { Text(linkError ?? "") }
            .sheet(item: $popup, onDismiss: { popupFailure = nil }) { popup in popupSheet(popup) }
        }
    }

    // A new window of the dashboard's, as a browser's new tab: Done closes it, the page beneath as it was.
    private func popupSheet(_ popup: Popup) -> some View {
        NavigationStack {
            Group {
                if let popupFailure {
                    ContentUnavailableView("Couldn’t open page", systemImage: "network.slash", description: Text(popupFailure))
                } else {
                    // Below the bar, over the home indicator: the page pads the bottom itself.
                    WebViewHost(view: popup.view).ignoresSafeArea(edges: .bottom)
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // Where an app can be added to the Home Screen, or run on its own.
                ToolbarItem(placement: .topBarLeading) {
                    Button { openInSafari(popup.view.url) } label: { Label("Open in Safari", systemImage: "safari") }
                }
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

    private func openInSafari(_ url: URL?) {
        guard let url, url.scheme?.lowercased() == "https" else { return }
        UIApplication.shared.open(url)
    }
}

/// A page the dashboard opened in a new window: a second web view, made by WebKit's configuration for it,
/// so it shares the first one's cookies and rules.
struct Popup: Identifiable {
    let id = UUID()
    let view: WKWebView
}

/// Shows a web view made elsewhere: the popup's, which WebKit asked for.
private struct WebViewHost: UIViewRepresentable {
    let view: WKWebView
    func makeUIView(context: Context) -> WKWebView { view }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

private struct Page: UIViewRepresentable {
    let origin: URL
    let dark: (Bool?) -> Void
    let linkFailed: (String) -> Void
    let failed: (String) -> Void
    let opened: (WKWebView) -> Void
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

    func updateUIView(_ view: WKWebView, context: Context) {}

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
        /// The page's web view, and the sheet's while there is one.
        private weak var view: WKWebView?
        private weak var popup: WKWebView?
        private var ground: NSKeyValueObservation?
        /// GitHub sign-ins under way, by web view: see `continuesSignIn`.
        private var signIns: [ObjectIdentifier: SignIn] = [:]
        private enum SignIn {
            /// Heading for /api/auth/github: the next stop may be GitHub.
            case starting
            /// On GitHub, at this host, until back on the server.
            case at(String)
        }

        init(page: Page) { self.page = page }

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
        // follow the system's scheme as the page does (it has no scheme of its own). None yet: the system's style.
        func attach(_ view: WKWebView) {
            self.view = view
            ground = view.observe(\.themeColor, options: [.initial, .new]) { [weak self] view, _ in
                var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
                let known = view.themeColor?.resolvedColor(with: view.traitCollection)
                    .getRed(&red, green: &green, blue: &blue, alpha: &alpha) ?? false
                let dark: Bool? = known ? 0.2126 * red + 0.7152 * green + 0.0722 * blue < 0.5 : nil
                DispatchQueue.main.async { self?.page.dark(dark) }
            }
        }

        // The server's own origin: HTTPS, its host and port.
        private func isSameOrigin(scheme: String?, host: String?, port: Int?) -> Bool {
            scheme?.lowercased() == "https" && host?.lowercased() == page.origin.host &&
                (port ?? 443) == (page.origin.port ?? 443)
        }

        private func isSameOrigin(_ url: URL?) -> Bool { isSameOrigin(scheme: url?.scheme, host: url?.host, port: url?.port) }

        // A document of the dashboard's, the only kind that opens a sheet: a main frame with the server's own security
        // origin (an artifact's is opaque, even at the same address, as the server sandboxes every artifact response),
        // under /_/ (artifacts are served under /c/ and /s/).
        private func isDashboard(_ frame: WKFrameInfo) -> Bool {
            let security = frame.securityOrigin
            let path = frame.request.url?.path ?? ""
            return frame.isMainFrame && isSameOrigin(frame.request.url) && (path == "/_" || path.hasPrefix("/_/")) &&
                isSameOrigin(scheme: security.protocol, host: security.host, port: security.port == 0 ? nil : security.port)
        }

        // GitHub sign-in (oauth.ts) runs in the page, so its session cookie lands in this web view's store
        // (ASWebAuthenticationSession has a store of its own): the server's /api/auth/github redirects to GitHub's
        // authorize page, GitHub's own pages follow (sign-in, two-factor, authorize), and GitHub redirects back to
        // /api/auth/github/callback. That round trip is the only one a main frame makes off the server: it starts only on
        // the redirect out of /api/auth/github, to an HTTPS page whose redirect_uri is this server's callback; stays on
        // that one host (github.com, or Enterprise Server's); and ends on any return to the server.
        private func continuesSignIn(_ url: URL, in key: ObjectIdentifier) -> Bool {
            guard url.scheme?.lowercased() == "https", let host = url.host?.lowercased(),
                  url.user == nil, url.password == nil else { return false }
            switch signIns[key] {
            case .starting?:
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                let callback = query.first { $0.name == "redirect_uri" }?.value.flatMap { URL(string: $0) }
                guard isSameOrigin(callback), callback?.path == "/api/auth/github/callback" else { return false }
                signIns[key] = .at(host)
                return true
            case .at(let current)?:
                return host == current
            case nil:
                return false
            }
        }

        private func isSigningIn(at url: URL?, in key: ObjectIdentifier) -> Bool {
            guard case .at(let host)? = signIns[key] else { return false }
            return url?.scheme?.lowercased() == "https" && url?.host?.lowercased() == host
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
                if webView === view && webView.url == nil { page.failed("The address redirects outside this server.") }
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
            signIns[ObjectIdentifier(popup)] = nil
            self.popup = popup
            page.opened(popup)
            return popup
        }

        func webViewDidClose(_ webView: WKWebView) {
            if webView === popup { page.closed() }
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
            if isSameOrigin(url) {
                // On the server: any sign-in is over, and one may start.
                signIns[key] = url.path == "/api/auth/github" ? .starting : nil
                decisionHandler(.allow)
            } else if continuesSignIn(url, in: key) {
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
            if !isSameOrigin(http.url) && !isSigningIn(at: http.url, in: key) {
                decisionHandler(.cancel)
                fail(webView, "Unexpected response from outside this server.")
            } else if webView === view && isSameOrigin(http.url) && http.statusCode >= 400 {
                // The page's own errors; a sheet, or GitHub, shows its own error page and has a way back.
                decisionHandler(.cancel)
                fail(webView, "Unexpected response: HTTP \(http.statusCode).")
            } else {
                decisionHandler(.allow)
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            report(error, in: webView)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            report(error, in: webView)
        }

        // Not a load we stopped ourselves: cancelled, or interrupted by a policy above (which said why).
        private func report(_ error: Error, in webView: WKWebView) {
            let ns = error as NSError
            if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
            if ns.domain == "WebKitErrorDomain" && ns.code == 102 { return }
            fail(webView, ns.localizedDescription)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            fail(webView, "The web view stopped running.")
        }
    }
}
