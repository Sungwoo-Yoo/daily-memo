// 휴대폰 기본 기능 (Android 의 NativePlugin.java 와 같은 API, JS 쪽: mobile/src/native.js)
//  - request: WKWebView 의 fetch 는 CORS 에 막히고 WebDAV 의 PROPFIND/MKCOL 도 못 보낸다 → 기기에서 직접 HTTP
//  - secure*: 비밀번호·로그인 토큰은 iOS 키체인(이 기기에서만, 잠금 해제 후 읽기)에 둔다
//  - quickList/quickDone: 바로가기로 적은 빠른 메모 꺼내기 (QuickMemo.swift)
import Foundation
import Capacitor
import Security

@objc(DailyMemoNativePlugin)
public class DailyMemoNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DailyMemoNativePlugin"
    public let jsName = "DailyMemoNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureRemove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quickList", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quickDone", returnType: CAPPluginReturnPromise),
    ]

    public override func load() {
        NotificationCenter.default.addObserver(forName: QuickInbox.changed, object: nil, queue: .main) { [weak self] _ in
            self?.notifyListeners("quick", data: [:])
        }
    }

    @objc func quickList(_ call: CAPPluginCall) {
        call.resolve(["items": QuickInbox.list()])
    }

    @objc func quickDone(_ call: CAPPluginCall) {
        for id in call.getArray("ids", String.self) ?? [] { QuickInbox.done(id) }
        call.resolve()
    }

    // 쿠키·캐시를 남기지 않는 세션 (WebDAV 응답이 캐시되면 동기화가 어긋난다)
    private lazy var session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.timeoutIntervalForRequest = 60
        c.timeoutIntervalForResource = 300
        return URLSession(configuration: c)
    }()

    @objc func request(_ call: CAPPluginCall) {
        guard let s = call.getString("url"), let url = URL(string: s) else {
            call.reject("url 이 없습니다")
            return
        }
        let method = (call.getString("method") ?? "GET").uppercased()
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = Double(call.getInt("timeoutMs") ?? 60000) / 1000
        for (k, v) in call.getObject("headers") ?? [:] {
            if let v = v as? String { req.setValue(v, forHTTPHeaderField: k) }
        }
        if method != "GET" && method != "HEAD" {
            if let b = call.getString("body") {
                guard let d = Data(base64Encoded: b) else {
                    call.reject("body 가 base64 가 아닙니다")
                    return
                }
                req.httpBody = d
            } else if ["POST", "PUT", "PATCH", "PROPPATCH", "REPORT"].contains(method) {
                req.httpBody = Data()
            }
        }
        session.dataTask(with: req) { data, resp, err in
            if let err = err {
                call.reject(err.localizedDescription, "NETWORK")
                return
            }
            guard let h = resp as? HTTPURLResponse else {
                call.reject("응답이 없습니다", "NETWORK")
                return
            }
            var headers = JSObject()
            for (k, v) in h.allHeaderFields {
                headers[String(describing: k).lowercased()] = String(describing: v)
            }
            call.resolve([
                "status": h.statusCode,
                "headers": headers,
                "body": (data ?? Data()).base64EncodedString(),
            ])
        }.resume()
    }

    // ---------------------------------------------------------------- 보안 저장소 (키체인)
    private let service = "org.dailymemo.app.secure"

    private func query(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
    }

    @objc func secureSet(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("key 가 없습니다")
            return
        }
        let value = call.getString("value") ?? ""
        SecItemDelete(query(key) as CFDictionary)
        if value.isEmpty {
            call.resolve()
            return
        }
        var add = query(key)
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        if status == errSecSuccess {
            call.resolve()
        } else {
            call.reject("키체인에 저장하지 못했어요 (\(status))")
        }
    }

    @objc func secureGet(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("key 가 없습니다")
            return
        }
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecSuccess, let d = item as? Data, let s = String(data: d, encoding: .utf8) {
            call.resolve(["value": s])
        } else if status == errSecItemNotFound {
            call.resolve(["value": ""])
        } else {
            // 기기를 켠 뒤 아직 잠금을 풀지 않았을 때 등: 없는 것과 구별해야 저장된 로그인을 지우지 않는다
            call.reject("키체인을 읽지 못했어요 (\(status))")
        }
    }

    @objc func secureRemove(_ call: CAPPluginCall) {
        if let key = call.getString("key"), !key.isEmpty {
            SecItemDelete(query(key) as CFDictionary)
        }
        call.resolve()
    }
}

// 앱 화면: Capacitor 화면에 위 플러그인을 붙인다 (CapacitorView.swift 가 이걸 띄운다)
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(DailyMemoNativePlugin())
        // 웹 화면이 그려지기 전의 바탕: 시작 화면(Splash)과 같은 색으로 해서 흰 화면이 번쩍이지 않게
        let paper = UIColor { $0.userInterfaceStyle == .dark
            ? UIColor(red: 27 / 255, green: 29 / 255, blue: 34 / 255, alpha: 1)
            : UIColor(red: 251 / 255, green: 250 / 255, blue: 247 / 255, alpha: 1) }
        webView?.isOpaque = false
        webView?.backgroundColor = paper
        webView?.scrollView.backgroundColor = paper
    }
}
