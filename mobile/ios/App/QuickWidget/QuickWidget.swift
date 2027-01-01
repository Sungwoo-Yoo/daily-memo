// 빠른 메모 위젯 (홈 화면 · 잠금 화면): 누르면 앱이 입력창(App/QuickMemo.swift)을 바로 띄운다.
//  - 아이폰 위젯 안에서는 글자를 입력할 수 없다
//  - 메모 내용은 읽지도 보여 주지도 않으므로 앱과 나눠 쓰는 저장소(App Group)가 필요 없다
import SwiftUI
import WidgetKit

// 누르면 앱이 받는 주소 (App/App.swift). 위젯의 주소는 늘 자기 앱으로만 가므로 따로 등록하지 않는다
private let quickURL = URL(string: "dailymemo://quick")

struct DayEntry: TimelineEntry {
    let date: Date
}

struct DayProvider: TimelineProvider {
    func placeholder(in context: Context) -> DayEntry { DayEntry(date: Date()) }

    func getSnapshot(in context: Context, completion: @escaping (DayEntry) -> Void) {
        completion(DayEntry(date: Date()))
    }

    // 자정마다 날짜가 넘어가게 일주일치를 미리 준다
    func getTimeline(in context: Context, completion: @escaping (Timeline<DayEntry>) -> Void) {
        let now = Date()
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: now)
        let next = (1...7).compactMap { calendar.date(byAdding: .day, value: $0, to: today) }
        completion(Timeline(entries: ([now] + next).map { DayEntry(date: $0) }, policy: .atEnd))
    }
}

private struct Palette {
    let scheme: ColorScheme
    private func rgb(_ r: Double, _ g: Double, _ b: Double) -> Color { Color(red: r / 255, green: g / 255, blue: b / 255) }
    var paper: Color { scheme == .dark ? rgb(27, 29, 34) : rgb(251, 250, 247) }
    var ink: Color { scheme == .dark ? rgb(236, 233, 227) : rgb(35, 33, 30) }
    var soft: Color { scheme == .dark ? rgb(168, 164, 156) : rgb(111, 106, 97) }
    var field: Color { scheme == .dark ? rgb(35, 38, 45) : .white }
    var line: Color { scheme == .dark ? rgb(58, 63, 73) : rgb(227, 223, 214) }
    var accent: Color { scheme == .dark ? rgb(255, 138, 92) : rgb(192, 74, 34) }
}

private struct Paper: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View { Palette(scheme: scheme).paper }
}

struct QuickWidgetView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme
    let entry: DayEntry

    private func text(_ pattern: String) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ko_KR")
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = pattern
        return f.string(from: entry.date)
    }

    var body: some View {
        content
            .widgetURL(quickURL)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("메모 적기")
            .accessibilityAddTraits(.isButton)
    }

    @ViewBuilder private var content: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "square.and.pencil").font(.title2).widgetAccentable()
            }
            .background(for: Color.clear)
        case .accessoryRectangular:
            HStack(spacing: 8) {
                Image(systemName: "square.and.pencil").font(.title2).widgetAccentable()
                Text("메모 적기").font(.headline)
                Spacer(minLength: 0)
            }
            .background(for: Color.clear)
        default:
            home.background(for: Paper())
        }
    }

    // 입력칸처럼 생긴 단추: 날짜 아래에 "메모 적기…" 칸
    private var home: some View {
        let color = Palette(scheme: scheme)
        return VStack(alignment: .leading, spacing: 0) {
            Text(text("M월 d일")).font(.system(size: 22, weight: .bold)).foregroundColor(color.ink)
            Text(text("EEEE")).font(.system(size: 13)).foregroundColor(color.soft).padding(.top, 2)
            Spacer(minLength: 8)
            HStack(spacing: 4) {
                Text("메모 적기…").font(.system(size: 15)).foregroundColor(color.soft)
                Spacer(minLength: 0)
                Image(systemName: "arrow.up.circle.fill").font(.system(size: 26)).foregroundColor(color.accent).widgetAccentable()
            }
            .padding(EdgeInsets(top: 6, leading: 13, bottom: 6, trailing: 6))
            .background(Capsule().fill(color.field))
            .overlay(Capsule().strokeBorder(color.line, lineWidth: 1))
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

private extension View {
    // iOS 17 부터는 바탕을 따로 알려 줘야 하고 여백도 시스템이 준다
    @ViewBuilder func background<B: View>(for paper: B) -> some View {
        if #available(iOS 17.0, *) {
            containerBackground(for: .widget) { paper }
        } else if B.self == Paper.self {
            padding(16).background(paper)
        } else {
            self
        }
    }
}

@main
struct QuickWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "org.dailymemo.app.quick", provider: DayProvider()) { QuickWidgetView(entry: $0) }
            .configurationDisplayName("빠른 메모")
            .description("누르고 적은 뒤 엔터를 누르면 오늘 메모에 들어가요.")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular])
    }
}
