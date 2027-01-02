// 시뮬레이터의 진짜 홈 화면에 빠른 메모 위젯을 놓고, 눌러서, 적고 엔터를 친다 (CI: mobile.yml 의 ios-widget 작업)
// 앱 프로젝트와 따로 둔 시험 전용 프로젝트라 앱에는 아무것도 들어가지 않는다
import XCTest

final class WidgetTest: XCTestCase {
    private let home = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private let app = XCUIApplication(bundleIdentifier: "org.dailymemo.app")
    private let folder = "/tmp/ios-widget"

    override func setUp() { continueAfterFailure = false }

    private func shot(_ name: String) {
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(folder)/\(name).png"))
    }

    // 영어 · 한국어 시뮬레이터 모두에서
    private func find(_ q: XCUIElementQuery, _ labels: [String], _ seconds: TimeInterval = 15) -> XCUIElement? {
        let e = q.matching(NSPredicate(format: "label IN %@ OR identifier IN %@", labels, labels)).firstMatch
        return e.waitForExistence(timeout: seconds) ? e : nil
    }

    private func need(_ e: XCUIElement?, _ what: String) throws -> XCUIElement {
        if let e = e { return e }
        shot("fail")
        print("=== 화면 구조 (\(what)) ===\n\(home.debugDescription)")
        throw NSError(domain: "WidgetTest", code: 1, userInfo: [NSLocalizedDescriptionKey: "찾지 못함: \(what)"])
    }

    private func write(_ text: String, _ name: String) throws {
        let up = app.wait(for: .runningForeground, timeout: 60)
        if !up { shot("fail"); print("=== 앱 상태 \(app.state.rawValue) ===\n\(home.debugDescription)") }
        XCTAssertTrue(up, "앱이 뜸")
        let title = app.navigationBars["오늘 메모에 추가"]
        if !title.waitForExistence(timeout: 40) { shot("fail"); print(app.debugDescription) }
        XCTAssertTrue(title.exists, "위젯을 누르면 입력창이 뜸")
        let field = app.textViews["빠른 메모"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        // 칸을 누르지 않고 바로 친다: 커서가 이미 들어가 있어야 한다
        let focus = expectation(for: NSPredicate(format: "hasKeyboardFocus == true"), evaluatedWith: field)
        wait(for: [focus], timeout: 15)
        app.typeText(text)
        shot(name)
        app.typeText("\n")
        XCTAssertTrue(title.waitForNonExistence(timeout: 15), "엔터를 누르면 저장되고 닫힘")
    }

    private func tapWidget() throws {
        XCUIDevice.shared.press(.home)
        sleep(2)
        // 위젯은 다른 쪽(두 번째 홈 화면)에 있을 수 있다: 홈 단추를 누르면 첫 쪽으로 간다
        let all = home.icons.matching(NSPredicate(format: "label == %@ AND value BEGINSWITH %@", "Daily Memo", "Widget"))
        for _ in 0..<4 {
            if let w = all.allElementsBoundByIndex.first(where: { $0.exists && $0.isHittable }) {
                // 위젯 아래의 이름이 아니라 그림 가운데쯤
                return w.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.4)).tap()
            }
            home.swipeLeft()
            sleep(2)
        }
        _ = try need(nil, "홈 화면의 위젯")
    }

    func testWidget() throws {
        XCUIDevice.shared.press(.home)
        sleep(2)
        // 홈 화면 편집 → 위젯 추가
        home.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72)).press(forDuration: 3)
        try need(find(home.buttons, ["Edit", "편집"]), "편집").tap()
        try need(find(home.buttons, ["Add Widget", "위젯 추가"]), "위젯 추가").tap()
        let search = home.searchFields.firstMatch
        try need(search.waitForExistence(timeout: 20) ? search : nil, "위젯 검색").tap()
        search.typeText("Daily")
        sleep(3)
        shot("1-search")
        let hit = home.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND elementType IN %@", "Daily Memo", [XCUIElement.ElementType.cell.rawValue, XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.staticText.rawValue])).firstMatch
        try need(hit.waitForExistence(timeout: 20) ? hit : nil, "위젯 목록의 Daily Memo").tap()
        sleep(3)
        shot("2-gallery")
        home.swipeLeft()
        sleep(2)
        shot("3-gallery-wide")
        let add = home.buttons.matching(NSPredicate(format: "label CONTAINS %@ OR label CONTAINS %@", "Add Widget", "위젯 추가")).allElementsBoundByIndex.last { $0.isHittable }
        try need(add, "위젯 추가 단추").tap()
        sleep(3)
        XCUIDevice.shared.press(.home) // 편집 끝
        sleep(2)
        shot("4-home")

        app.terminate()
        try tapWidget()
        try write("WidgetCold", "5-quick-cold")
        try tapWidget()
        try write("WidgetWarm", "6-quick-warm")

        // 둘 다 오늘 메모에 한 번씩
        let note = app.webViews.firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 20))
        sleep(4)
        shot("7-note")
        let text = app.debugDescription
        for t in ["WidgetCold", "WidgetWarm"] {
            if !text.contains(t) { print(text) }
            XCTAssertTrue(text.contains(t), "\(t) 가 오늘 메모에 들어감")
        }
    }
}
