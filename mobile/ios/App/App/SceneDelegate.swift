import UIKit

// SwiftUI owns the window, and a scene delegate that implements
// scene(_:openURLContexts:) would take URL delivery away from App.swift's .onOpenURL.
// This exists for per-scene UIKit APIs that SwiftUI does not surface: 앱 아이콘 길게 누르기(빠른 메모)
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    // 꺼져 있던 앱을 바로가기로 켤 때
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        var type = connectionOptions.shortcutItem?.type
        #if DEBUG
        if UserDefaults.standard.string(forKey: "dmQuickTest") != nil { type = QuickMemoController.shortcutType }
        #endif
        open(type, in: scene)
    }

    // 켜져 있던 앱을 바로가기로 올릴 때
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
        completionHandler(open(shortcutItem.type, in: windowScene))
    }

    @discardableResult
    private func open(_ type: String?, in scene: UIScene) -> Bool {
        guard type == QuickMemoController.shortcutType, let ws = scene as? UIWindowScene else { return false }
        // SwiftUI 가 앱 화면을 만든 다음에
        DispatchQueue.main.async { QuickMemoController.show(in: ws) }
        return true
    }
}
