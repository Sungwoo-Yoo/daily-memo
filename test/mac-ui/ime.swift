// macOS 한글 입력 재현 도구 (CI 맥 서버용)
//   ime trusted                 손쉬운 사용(키 입력 보내기) 권한 확인
//   ime korean                  두벌식 한글 입력기를 켜고 고른다
//   ime abc                     영문(ABC) 입력기를 고른다
//   ime current                 지금 입력기 이름
//   ime type <qwerty 글쇠>       예: "dkssud" → 두벌식에서 안녕 (실제 키 입력이라 입력기를 거친다)
//   ime key <이름>               left right return space esc delete
//   ime click <x> <y>           화면 좌표(점)에 왼쪽 클릭
import Carbon
import CoreGraphics
import Foundation
import ApplicationServices

let args = CommandLine.arguments.dropFirst()
let cmd = args.first ?? ""

func sources(_ props: [String: Any], includeAll: Bool) -> [TISInputSource] {
  (TISCreateInputSourceList(props as CFDictionary, includeAll)?.takeRetainedValue() as? [TISInputSource]) ?? []
}
func prop(_ s: TISInputSource, _ key: CFString) -> String {
  guard let p = TISGetInputSourceProperty(s, key) else { return "" }
  return Unmanaged<CFString>.fromOpaque(p).takeUnretainedValue() as String
}
func select(_ id: String) -> Bool {
  let list = sources([kTISPropertyInputSourceID as String: id], includeAll: true)
  guard let s = list.first else { print("입력기 없음: \(id)"); return false }
  var r = TISEnableInputSource(s)
  if r != noErr { print("enable \(id) 실패 \(r)") }
  r = TISSelectInputSource(s)
  if r != noErr { print("select \(id) 실패 \(r)") }
  return r == noErr
}

let codes: [Character: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14,
  "r": 15, "y": 16, "t": 17, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, " ": 49,
]
let named: [String: CGKeyCode] = ["left": 123, "right": 124, "return": 36, "space": 49, "esc": 53, "delete": 51, "down": 125, "up": 126]
let src = CGEventSource(stateID: .hidSystemState)

func press(_ k: CGKeyCode, shift: Bool = false) {
  let d = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: true)
  let u = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: false)
  if shift { d?.flags = .maskShift; u?.flags = .maskShift }
  d?.post(tap: .cghidEventTap)
  usleep(25_000)
  u?.post(tap: .cghidEventTap)
  usleep(70_000) // 사람이 빠르게 치는 정도
}

switch cmd {
case "trusted":
  print(AXIsProcessTrusted() ? "trusted" : "NOT trusted")
case "korean":
  let all = sources([kTISPropertyInputSourceCategory as String: kTISCategoryKeyboardInputSource as String], includeAll: true)
  for s in all where prop(s, kTISPropertyInputSourceID).lowercased().contains("korean") { print("  있음:", prop(s, kTISPropertyInputSourceID)) }
  _ = select("com.apple.inputmethod.Korean")
  print(select("com.apple.inputmethod.Korean.2SetKorean") ? "ok" : "fail")
case "abc":
  print(select("com.apple.keylayout.ABC") ? "ok" : "fail")
case "current":
  print(prop(TISCopyCurrentKeyboardInputSource().takeRetainedValue(), kTISPropertyInputSourceID))
case "type":
  for ch in args.dropFirst().joined(separator: " ") {
    let lower = Character(ch.lowercased())
    guard let k = codes[lower] else { continue }
    press(k, shift: ch.isUppercase)
  }
case "key":
  for n in args.dropFirst() { if let k = named[n] { press(k) } }
case "ctrlspace":
  // 시스템 단축키 "이전 입력 소스 선택" (Ctrl+Space)
  let d = CGEvent(keyboardEventSource: src, virtualKey: 49, keyDown: true)
  let u = CGEvent(keyboardEventSource: src, virtualKey: 49, keyDown: false)
  d?.flags = .maskControl; u?.flags = .maskControl
  d?.post(tap: .cghidEventTap); usleep(40_000); u?.post(tap: .cghidEventTap); usleep(300_000)
case "capslock":
  // 한/영 전환 (Caps Lock 으로 ABC 입력 소스 전환 설정일 때)
  press(57)
case "click":
  let a = Array(args.dropFirst()).compactMap { Double($0) }
  let p = CGPoint(x: a[0], y: a[1])
  CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(60_000)
  CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(60_000)
  CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(120_000)
case "drag":
  let a = Array(args.dropFirst()).compactMap { Double($0) }
  let p1 = CGPoint(x: a[0], y: a[1]), p2 = CGPoint(x: a[2], y: a[3])
  CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p1, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(100_000)
  CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: p1, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(150_000)
  for i in 1...20 {
    let t = Double(i) / 20
    let p = CGPoint(x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t)
    CGEvent(mouseEventSource: src, mouseType: .leftMouseDragged, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(20_000)
  }
  usleep(100_000)
  CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: p2, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(300_000)
default:
  print("usage: ime trusted|korean|abc|current|type <keys>|key <name>|click x y")
  exit(2)
}
