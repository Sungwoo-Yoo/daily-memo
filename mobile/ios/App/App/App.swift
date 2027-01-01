import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            ZStack {
                // 키보드 뒤로 비치는 바탕
                Color(uiColor: MainViewController.paper).ignoresSafeArea()
                // 상태 표시줄 · 홈 막대 아래까지 채우되, 키보드 자리는 비운다.
                // (Capacitor 의 기본값 .ignoresSafeArea() 는 키보드까지 무시해서, 키보드가 입력칸을 덮는다: ionic-team/capacitor#8822)
                CapacitorView().ignoresSafeArea(.container)
            }
            .onOpenURL { url in
                // 빠른 메모 위젯을 눌렀을 때 (QuickWidget/QuickWidget.swift)
                if url.scheme == "dailymemo", url.host == "quick" {
                    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                    if let scene = scenes.first(where: { $0.activationState != .background }) ?? scenes.first { QuickMemoController.show(in: scene) }
                    return
                }
                SceneDelegateProxy.shared.handle(openURL: url)
            }
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                SceneDelegateProxy.shared.handle(userActivity: activity)
            }
        }
    }
}
