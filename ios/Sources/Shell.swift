import SwiftUI
import UIKit

// A UIKit shell around SwiftUI, so the root controller can set the status bar's style from the page's own ground:
// SwiftUI's colour scheme would also reach the web view, and change the page's prefers-color-scheme.
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Long-press the app icon: the way to the saved addresses, out of the page's way.
        application.shortcutItems = [UIApplicationShortcutItem(
            type: Shell.addressesShortcut, localizedTitle: "Change Address", localizedSubtitle: nil,
            icon: UIApplicationShortcutIcon(systemImageName: "server.rack"), userInfo: nil)]
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

/// A scene's native state around the page: the Addresses sheet, and the page's ground for the status bar.
final class Shell: ObservableObject {
    static let addressesShortcut = "addresses"
    @Published var showsAddresses = false
    /// Closes the page's sheet, while one is up. One sheet at a time: Addresses waits for it to go.
    var closePopup: (() -> Void)?
    private var addressesAfterPopup = false
    /// Whether the page's ground is dark; nil until it has one, or with no page. Only the status bar reads it.
    var dark: Bool? { didSet { if dark != oldValue { darkChanged?() } } }
    var darkChanged: (() -> Void)?

    func showAddresses() {
        guard let closePopup else {
            showsAddresses = true
            return
        }
        addressesAfterPopup = true
        closePopup()
    }

    /// The page's sheet is gone: Addresses next, if they waited for it.
    func popupClosed() {
        closePopup = nil
        if addressesAfterPopup {
            addressesAfterPopup = false
            showsAddresses = true
        }
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let shell = Shell()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = RootController(shell: shell)
        window.makeKeyAndVisible()
        self.window = window
        if let item = options.shortcutItem { _ = perform(item) }
    }

    func windowScene(_ scene: UIWindowScene, performActionFor item: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        completionHandler(perform(item))
    }

    private func perform(_ item: UIApplicationShortcutItem) -> Bool {
        guard item.type == Shell.addressesShortcut else { return false }
        shell.showAddresses()
        return true
    }
}

private final class RootController: UIHostingController<Connection> {
    private let shell: Shell

    init(shell: Shell) {
        self.shell = shell
        super.init(rootView: Connection(shell: shell))
        shell.darkChanged = { [weak self] in self?.setNeedsStatusBarAppearanceUpdate() }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    // Light text on a dark page, dark on a light one; the system's until the page has a ground.
    override var preferredStatusBarStyle: UIStatusBarStyle {
        switch shell.dark {
        case true?: .lightContent
        case false?: .darkContent
        case nil: .default
        }
    }
}
