// 화면 녹화(mp4)를 1/30 초마다 뜯어, 화면이 바뀔 때마다 "시각 평균R 평균G 평균B" 를 적고 그림으로 남긴다
//   swift ios-frames.swift <mp4> <그림 이름 앞부분>
import AVFoundation
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let asset = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
let prefix = CommandLine.arguments[2]
let gen = AVAssetImageGenerator(asset: asset)
gen.requestedTimeToleranceBefore = .zero
gen.requestedTimeToleranceAfter = CMTime(value: 1, timescale: 30)
gen.maximumSize = CGSize(width: 480, height: 1040)
let seconds = CMTimeGetSeconds(try await asset.load(.duration))
var last: [Int] = []
var saved = 0
var t = 0.0
while t < seconds {
    defer { t += 1.0 / 30 }
    guard let img = try? await gen.image(at: CMTime(seconds: t, preferredTimescale: 600)).image else { continue }
    // 8x16 칸으로 줄여 칸마다 비교하고, 전체 평균도 낸다
    let w = 8, h = 16
    var px = [UInt8](repeating: 0, count: w * h * 4)
    guard let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { continue }
    ctx.interpolationQuality = .high
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    let now = px.map(Int.init)
    let diff = last.isEmpty ? 999 : zip(now, last).map { abs($0 - $1) }.max()!
    if diff < 12 { continue }
    last = now
    let avg = (0..<3).map { c in stride(from: c, to: now.count, by: 4).reduce(0) { $0 + now[$1] } / (w * h) }
    print(String(format: "%.2f %d %d %d", t, avg[0], avg[1], avg[2]))
    if saved < 24, let out = CGImageDestinationCreateWithURL(URL(fileURLWithPath: String(format: "%@%02d.png", prefix, saved)) as CFURL, UTType.png.identifier as CFString, 1, nil) {
        CGImageDestinationAddImage(out, img, nil)
        CGImageDestinationFinalize(out)
        saved += 1
    }
}
