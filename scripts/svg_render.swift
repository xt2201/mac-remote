import AppKit
import Foundation
import WebKit

/// Renders an SVG file to an exact-pixel PNG using macOS WebKit.
final class SVGRenderer: NSObject, WKNavigationDelegate {
    private let webView: WKWebView
    private let outPath: String
    private let size: Int

    init(size: Int, outPath: String) {
        self.size = size
        self.outPath = outPath
        let config = WKWebViewConfiguration()
        self.webView = WKWebView(frame: NSRect(x: 0, y: 0, width: size, height: size), configuration: config)
        self.webView.setValue(false, forKey: "drawsBackground")
        super.init()
        self.webView.navigationDelegate = self
    }

    func render(svgPath: String) {
        guard let svg = try? String(contentsOfFile: svgPath, encoding: .utf8) else {
            fputs("Failed to read \(svgPath)\n", stderr)
            exit(1)
        }
        let html = """
        <!doctype html>
        <html>
        <head><meta charset="utf-8"><style>
        html, body { margin:0; padding:0; width:\(size)px; height:\(size)px; overflow:hidden; background:transparent; }
        svg { display:block; width:\(size)px; height:\(size)px; }
        </style></head>
        <body>\(svg)</body>
        </html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let cfg = WKSnapshotConfiguration()
        cfg.rect = CGRect(x: 0, y: 0, width: size, height: size)
        cfg.snapshotWidth = NSNumber(value: size)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) {
            webView.takeSnapshot(with: cfg) { image, error in
                if let error = error {
                    fputs("Snapshot error: \(error)\n", stderr)
                    exit(1)
                }
                guard let image = image,
                      let tiff = image.tiffRepresentation,
                      let rep = NSBitmapImageRep(data: tiff),
                      let exactRep = NSBitmapImageRep(
                          bitmapDataPlanes: nil,
                          pixelsWide: self.size,
                          pixelsHigh: self.size,
                          bitsPerSample: 8,
                          samplesPerPixel: 4,
                          hasAlpha: true,
                          isPlanar: false,
                          colorSpaceName: .deviceRGB,
                          bytesPerRow: 0,
                          bitsPerPixel: 0
                      )
                else {
                    fputs("Bitmap conversion failed\n", stderr)
                    exit(1)
                }
                exactRep.size = NSSize(width: self.size, height: self.size)
                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: exactRep)
                NSGraphicsContext.current?.imageInterpolation = .high
                rep.draw(in: NSRect(x: 0, y: 0, width: self.size, height: self.size))
                NSGraphicsContext.restoreGraphicsState()

                guard let png = exactRep.representation(using: .png, properties: [:]) else {
                    fputs("PNG encode failed\n", stderr)
                    exit(1)
                }
                do {
                    try png.write(to: URL(fileURLWithPath: self.outPath))
                } catch {
                    fputs("Write error: \(error)\n", stderr)
                    exit(1)
                }
                CFRunLoopStop(CFRunLoopGetMain())
            }
        }
    }
}

guard CommandLine.arguments.count == 4,
      let size = Int(CommandLine.arguments[2]), size > 0
else {
    fputs("Usage: macremote-svg-render <input.svg> <size> <output.png>\n", stderr)
    exit(2)
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let renderer = SVGRenderer(size: size, outPath: CommandLine.arguments[3])
renderer.render(svgPath: CommandLine.arguments[1])
CFRunLoopRun()
