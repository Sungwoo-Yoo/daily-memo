// 빠른 메모: 위젯(QuickWidget) 또는 앱 아이콘을 길게 누르면 나오는 "빠른 메모" → 입력창 → 오늘 메모에 추가
//  - 적은 글은 먼저 파일로 넣어 두고(QuickInbox), 앱(JS: mobile/src/backend.js 의 takeQuick)이 메모에 합친 뒤 지운다
//  - 앱 화면 위에 따로 띄우므로 잠금(PIN)을 쓰는 사람도 바로 적을 수 있다. 쓰기만 하고 기존 메모는 보여 주지 않는다
import UIKit

enum QuickInbox {
    static let changed = Notification.Name("DailyMemoQuickChanged")
    static let maxLength = 20000

    // 메모 폴더(Documents)가 아닌 곳: 앱이 그 폴더 전체를 자기 파일로 다루기 때문
    private static func dir() throws -> URL {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let d = base.appendingPathComponent("quick-inbox", isDirectory: true)
        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    private static func format(_ pattern: String, _ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX") // 기기의 달력(불기 등) · 12시간제 설정과 상관없이
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = pattern
        return f.string(from: date)
    }

    static func add(_ text: String) throws {
        let now = Date()
        let id = String(format: "%013lld-%@", Int64(now.timeIntervalSince1970 * 1000), String(UUID().uuidString.lowercased().prefix(8)))
        let item = ["id": id, "date": format("yyyy-MM-dd", now), "time": format("HH:mm", now), "text": String(text.prefix(maxLength))]
        let data = try JSONSerialization.data(withJSONObject: item)
        try data.write(to: dir().appendingPathComponent(id + ".json"), options: .atomic)
        NotificationCenter.default.post(name: changed, object: nil)
    }

    static func list() -> [[String: String]] {
        guard let d = try? dir(), let names = try? FileManager.default.contentsOfDirectory(atPath: d.path) else { return [] }
        // 이름이 시각으로 시작하므로 적은 차례. 읽지 못한 것은 지우지 않고 다음에 다시 본다
        return names.filter { $0.hasSuffix(".json") }.sorted().compactMap { name in
            guard let data = try? Data(contentsOf: d.appendingPathComponent(name)) else { return nil }
            return (try? JSONSerialization.jsonObject(with: data)) as? [String: String]
        }
    }

    static func done(_ id: String) {
        guard !id.isEmpty, id.allSatisfy({ $0.isHexDigit || $0 == "-" }), let d = try? dir() else { return }
        try? FileManager.default.removeItem(at: d.appendingPathComponent(id + ".json"))
    }
}

final class QuickMemoController: UIViewController, UITextViewDelegate, UIAdaptivePresentationControllerDelegate {
    static let shortcutType = "org.dailymemo.app.quick"
    private static var window: UIWindow?

    private let textView = UITextView()
    private let hint = UILabel()
    private lazy var addButton = UIBarButtonItem(title: "추가", style: .done, target: self, action: #selector(save))

    // 앱 화면(웹뷰) 위에 따로 창을 띄운다
    static func show(in scene: UIWindowScene) {
        if window != nil { return } // 이미 적는 중
        let w = UIWindow(windowScene: scene)
        w.windowLevel = .normal + 1
        w.backgroundColor = .clear
        let root = UIViewController()
        root.view.backgroundColor = .clear
        w.rootViewController = root
        window = w
        w.makeKeyAndVisible()
        let memo = QuickMemoController()
        let nav = UINavigationController(rootViewController: memo)
        nav.modalPresentationStyle = .pageSheet
        nav.sheetPresentationController?.detents = [.medium(), .large()]
        nav.presentationController?.delegate = memo
        // 막 켜진 앱에서는 창이 화면에 붙은 다음에 띄워야 한다
        DispatchQueue.main.async { root.present(nav, animated: true) }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "오늘 메모에 추가"
        view.backgroundColor = .systemBackground
        let accent = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 1, green: 0.54, blue: 0.36, alpha: 1) : UIColor(red: 0.75, green: 0.29, blue: 0.13, alpha: 1) }
        view.tintColor = accent
        navigationController?.navigationBar.tintColor = accent
        navigationItem.leftBarButtonItem = UIBarButtonItem(title: "취소", style: .plain, target: self, action: #selector(cancel))
        navigationItem.rightBarButtonItem = addButton
        addButton.tintColor = accent // iOS 26 의 채워진 단추는 막대 색을 따르지 않는다
        addButton.isEnabled = false

        textView.font = .preferredFont(forTextStyle: .body)
        textView.adjustsFontForContentSizeCategory = true
        textView.delegate = self
        textView.returnKeyType = .send // 엔터로 바로 저장
        textView.enablesReturnKeyAutomatically = true
        textView.accessibilityLabel = "빠른 메모"
        textView.textContainerInset = UIEdgeInsets(top: 12, left: 14, bottom: 12, right: 14)
        hint.text = "떠오른 걸 적어 보세요"
        hint.font = textView.font
        hint.adjustsFontForContentSizeCategory = true
        hint.textColor = .placeholderText
        hint.isAccessibilityElement = false
        for v in [textView, hint] {
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
        }
        NSLayoutConstraint.activate([
            textView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            textView.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            textView.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            textView.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            hint.topAnchor.constraint(equalTo: textView.topAnchor, constant: 12),
            hint.leadingAnchor.constraint(equalTo: textView.leadingAnchor, constant: 19),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        textView.becomeFirstResponder()
        #if DEBUG
        // CI 시뮬레이터 시험(test/ios-run.cjs)용: 글을 넣고 잠시 뒤 추가를 누른다
        if let t = UserDefaults.standard.string(forKey: "dmQuickTest"), !t.isEmpty, textView.text.isEmpty {
            textView.text = t
            textViewDidChange(textView)
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in self?.save() }
        }
        #endif
    }

    private var trimmed: String { textView.text.trimmingCharacters(in: .whitespacesAndNewlines) }

    func textViewDidChange(_ textView: UITextView) {
        hint.isHidden = !textView.text.isEmpty
        addButton.isEnabled = !trimmed.isEmpty
        isModalInPresentation = !trimmed.isEmpty // 적은 게 있으면 쓸어내려도 그냥 닫히지 않게
        navigationController?.isModalInPresentation = isModalInPresentation
    }

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        guard text == "\n" else { return true }
        save()
        return false
    }

    @objc private func save() {
        guard !trimmed.isEmpty else { return }
        do {
            try QuickInbox.add(trimmed)
            close()
        } catch {
            // 적은 글이 사라지지 않게 창을 닫지 않는다
            let a = UIAlertController(title: "저장하지 못했어요", message: "저장 공간을 확인하고 다시 눌러 주세요.", preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "확인", style: .default))
            present(a, animated: true)
        }
    }

    @objc private func cancel() {
        if trimmed.isEmpty { return close() }
        let a = UIAlertController(title: "적은 내용을 버릴까요?", message: nil, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "계속 쓰기", style: .cancel))
        a.addAction(UIAlertAction(title: "버리기", style: .destructive) { [weak self] _ in self?.close() })
        present(a, animated: true)
    }

    private func close() {
        textView.resignFirstResponder()
        navigationController?.dismiss(animated: true) { Self.removeWindow() }
    }

    // 쓸어내려 닫음 / 적은 게 있어서 못 닫음
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { Self.removeWindow() }
    func presentationControllerDidAttemptToDismiss(_ presentationController: UIPresentationController) { cancel() }

    private static func removeWindow() {
        let scene = window?.windowScene
        window?.isHidden = true
        window = nil
        scene?.windows.first?.makeKey()
    }
}
