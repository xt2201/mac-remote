import AppKit
import AVFoundation
import CoreGraphics
import CoreImage
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit
import VideoToolbox

// MARK: - Binary Framing Protocol (stdout)
// Header: [type: UInt8][length: UInt32 BE][pts_us: UInt64 BE][payload: length bytes]
// Types: 0x01 = H.264 delta AU, 0x02 = JPEG frame, 0x03 = PCM s16le 48kHz 2ch,
//        0x04 = JSON event, 0x05 = H.264 keyframe AU

enum PacketType: UInt8 {
    case h264Delta = 0x01
    case jpegFrame = 0x02
    case audioPCM = 0x03
    case jsonEvent = 0x04
    case h264Keyframe = 0x05
}

final class FrameWriter: @unchecked Sendable {
    private let lock = NSLock()
    private let handle = FileHandle.standardOutput

    func write(type: PacketType, ptsUs: UInt64, payload: Data) {
        var header = Data(capacity: 13)
        header.append(type.rawValue)
        var lenBE = UInt32(payload.count).bigEndian
        withUnsafeBytes(of: &lenBE) { header.append(contentsOf: $0) }
        var ptsBE = ptsUs.bigEndian
        withUnsafeBytes(of: &ptsBE) { header.append(contentsOf: $0) }

        lock.lock()
        defer { lock.unlock() }
        handle.write(header)
        if !payload.isEmpty {
            handle.write(payload)
        }
    }

    func writeJSON(_ dict: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: dict, options: []) else {
            return
        }
        write(type: .jsonEvent, ptsUs: 0, payload: data)
    }
}

// MARK: - DisplayServices Brightness Helper (Privacy Dim)

final class DisplayBrightness {
    private typealias CanChangeFn = @convention(c) (CGDirectDisplayID) -> Bool
    private typealias GetFn = @convention(c) (CGDirectDisplayID, UnsafeMutablePointer<Float>) -> Int32
    private typealias SetFn = @convention(c) (CGDirectDisplayID, Float) -> Int32

    private var handle: UnsafeMutableRawPointer?
    private var canFn: CanChangeFn?
    private var getFn: GetFn?
    private var setFn: SetFn?

    init() {
        if let h = dlopen("/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices", RTLD_LAZY) {
            handle = h
            if let s = dlsym(h, "DisplayServicesCanChangeBrightness") {
                canFn = unsafeBitCast(s, to: CanChangeFn.self)
            }
            if let s = dlsym(h, "DisplayServicesGetBrightness") {
                getFn = unsafeBitCast(s, to: GetFn.self)
            }
            if let s = dlsym(h, "DisplayServicesSetBrightness") {
                setFn = unsafeBitCast(s, to: SetFn.self)
            }
        }
    }

    deinit {
        if let h = handle {
            dlclose(h)
        }
    }

    func canChange(displayID: CGDirectDisplayID) -> Bool {
        guard let canFn, setFn != nil, getFn != nil else { return false }
        return canFn(displayID)
    }

    func get(displayID: CGDirectDisplayID) -> Float? {
        guard let getFn, canChange(displayID: displayID) else { return nil }
        var val: Float = 0
        guard getFn(displayID, &val) == 0 else { return nil }
        return max(0.0, min(1.0, val))
    }

    func set(displayID: CGDirectDisplayID, value: Float) -> Bool {
        guard let setFn, canChange(displayID: displayID) else { return false }
        let clamped = max(0.0, min(1.0, value))
        return setFn(displayID, clamped) == 0
    }
}

// MARK: - H.264 VideoToolbox Encoder

final class H264Encoder: @unchecked Sendable {
    private var session: VTCompressionSession?
    private var width: Int32 = 0
    private var height: Int32 = 0
    private var bitrate: Int = 4_000_000
    private var fps: Int = 30
    private var forceKeyframe: Bool = true
    private let writer: FrameWriter
    private let lock = NSLock()
    private var encodeStartTimes: [Int64: TimeInterval] = [:]
    private var lastEncodeMs: Double = 0.0
    private static let startCode = Data([0x00, 0x00, 0x00, 0x01])

    init(writer: FrameWriter) {
        self.writer = writer
    }

    deinit {
        teardown()
    }

    func requestKeyframe() {
        lock.lock()
        forceKeyframe = true
        lock.unlock()
    }

    func configure(width: Int32, height: Int32, fps: Int, bitrate: Int) {
        lock.lock()
        defer { lock.unlock() }
        // Make dimensions even for H.264 YUV420
        let w = max(2, width & ~1)
        let h = max(2, height & ~1)
        if session != nil && w == self.width && h == self.height {
            self.fps = fps
            self.bitrate = bitrate
            if let s = session {
                VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bitrate))
                VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
                let bytesPerSec = Int(Double(bitrate) * 1.5 / 8.0)
                VTSessionSetProperty(s, key: kVTCompressionPropertyKey_DataRateLimits, value: [bytesPerSec, 1] as CFArray)
            }
            return
        }
        teardownLocked()
        self.width = w
        self.height = h
        self.fps = fps
        self.bitrate = bitrate
        self.forceKeyframe = true

        var newSession: VTCompressionSession?
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        let status = VTCompressionSessionCreate(
            allocator: kCFAllocatorDefault,
            width: w,
            height: h,
            codecType: kCMVideoCodecType_H264,
            encoderSpecification: nil,
            imageBufferAttributes: nil,
            compressedDataAllocator: nil,
            outputCallback: h264OutputCallback,
            refcon: refcon,
            compressionSessionOut: &newSession
        )
        guard status == noErr, let s = newSession else {
            writer.writeJSON(["event": "error", "message": "VTCompressionSessionCreate failed: \(status)"])
            return
        }

        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, value: kCFBooleanTrue)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxFrameDelayCount, value: NSNumber(value: 0))
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_Baseline_AutoLevel)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bitrate))
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
        let bytesPerSec = Int(Double(bitrate) * 1.5 / 8.0)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_DataRateLimits, value: [bytesPerSec, 1] as CFArray)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: max(fps * 2, 30)))
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: 2.0))
        VTCompressionSessionPrepareToEncodeFrames(s)
        session = s
    }

    func encode(pixelBuffer: CVPixelBuffer, pts: CMTime, duration: CMTime) {
        lock.lock()
        guard let s = session else {
            lock.unlock()
            return
        }
        let kf = forceKeyframe
        forceKeyframe = false
        let ptsKey = Int64((CMTimeGetSeconds(pts) * 1_000_000.0).rounded())
        encodeStartTimes[ptsKey] = CACurrentMediaTime()
        if encodeStartTimes.count > 120 {
            encodeStartTimes.removeAll(keepingCapacity: true)
        }
        lock.unlock()

        var frameProps: CFDictionary?
        if kf {
            frameProps = [kVTEncodeFrameOptionKey_ForceKeyFrame: kCFBooleanTrue] as CFDictionary
        }
        VTCompressionSessionEncodeFrame(
            s,
            imageBuffer: pixelBuffer,
            presentationTimeStamp: pts,
            duration: duration,
            frameProperties: frameProps,
            sourceFrameRefcon: nil,
            infoFlagsOut: nil
        )
    }

    func consumeLastEncodeMs() -> Double {
        lock.lock()
        defer { lock.unlock() }
        return lastEncodeMs
    }

    func handleEncodedSample(status: OSStatus, sampleBuffer: CMSampleBuffer?) {
        guard status == noErr, let sampleBuffer else { return }
        guard CMSampleBufferDataIsReady(sampleBuffer) else { return }

        var isKeyframe = false
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[CFString: Any]],
           let first = attachments.first {
            let notSync = (first[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false
            isKeyframe = !notSync
        }

        var annexB = Data()

        // Prepend SPS/PPS on keyframes so any client can decode immediately.
        if isKeyframe, let fmt = CMSampleBufferGetFormatDescription(sampleBuffer) {
            var paramCount: Int = 0
            if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                fmt, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil,
                parameterSetCountOut: &paramCount, nalUnitHeaderLengthOut: nil
            ) == noErr {
                for idx in 0..<paramCount {
                    var ptr: UnsafePointer<UInt8>?
                    var size: Int = 0
                    if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                        fmt, parameterSetIndex: idx, parameterSetPointerOut: &ptr, parameterSetSizeOut: &size,
                        parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil
                    ) == noErr, let ptr, size > 0 {
                        annexB.append(Self.startCode)
                        annexB.append(ptr, count: size)
                    }
                }
            }
        }

        guard let dataBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return }
        var totalLength: Int = 0
        var dataPointer: UnsafeMutablePointer<Int8>?
        guard CMBlockBufferGetDataPointer(dataBuffer, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &totalLength, dataPointerOut: &dataPointer) == noErr,
              let dataPointer, totalLength > 0 else { return }

        var offset = 0
        let avccHeaderLen = 4
        while offset + avccHeaderLen <= totalLength {
            var naluLenBE: UInt32 = 0
            memcpy(&naluLenBE, dataPointer.advanced(by: offset), avccHeaderLen)
            let naluLen = Int(UInt32(bigEndian: naluLenBE))
            offset += avccHeaderLen
            if naluLen <= 0 || offset + naluLen > totalLength { break }
            annexB.append(Self.startCode)
            dataPointer.advanced(by: offset).withMemoryRebound(to: UInt8.self, capacity: naluLen) { ptr in
                annexB.append(ptr, count: naluLen)
            }
            offset += naluLen
        }

        if annexB.isEmpty { return }
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let ptsUs: UInt64 = pts.isValid && !pts.isIndefinite ? UInt64(max(0.0, CMTimeGetSeconds(pts) * 1_000_000.0)) : 0
        lock.lock()
        if let tStart = encodeStartTimes.removeValue(forKey: Int64(ptsUs)) {
            lastEncodeMs = (CACurrentMediaTime() - tStart) * 1000.0
        }
        lock.unlock()
        writer.write(type: isKeyframe ? .h264Keyframe : .h264Delta, ptsUs: ptsUs, payload: annexB)
    }

    private func teardownLocked() {
        if let s = session {
            VTCompressionSessionCompleteFrames(s, untilPresentationTimeStamp: .invalid)
            VTCompressionSessionInvalidate(s)
            session = nil
        }
    }

    func teardown() {
        lock.lock()
        teardownLocked()
        lock.unlock()
    }
}

private func h264OutputCallback(
    outputCallbackRefCon: UnsafeMutableRawPointer?,
    sourceFrameRefCon: UnsafeMutableRawPointer?,
    status: OSStatus,
    infoFlags: VTEncodeInfoFlags,
    sampleBuffer: CMSampleBuffer?
) {
    guard let refCon = outputCallbackRefCon else { return }
    let encoder = Unmanaged<H264Encoder>.fromOpaque(refCon).takeUnretainedValue()
    encoder.handleEncodedSample(status: status, sampleBuffer: sampleBuffer)
}

// MARK: - Capture Engine

struct CaptureConfig {
    var displayID: CGDirectDisplayID = CGMainDisplayID()
    var fps: Int = 30
    var bitrate: Int = 3_500_000
    var scale: Double = 0.75
    var jpegScale: Double = 0.55
    var jpegQuality: Double = 0.48
    var jpegFps: Int = 10
    var videoMode: String = "both" // "h264", "jpeg", "both"
    var audio: Bool = false
    var showCursor: Bool = true
}

final class CaptureEngine: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let writer: FrameWriter
    private let brightness = DisplayBrightness()
    private let encoder: H264Encoder
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
    private let videoQueue = DispatchQueue(label: "macremote.capture.video", qos: .userInteractive)
    private let audioQueue = DispatchQueue(label: "macremote.capture.audio", qos: .userInteractive)
    private var stream: SCStream?
    private var config = CaptureConfig()
    private var lastJpegTime: TimeInterval = 0
    private var running = false
    private let configLock = NSLock()
    private var colorSpace = CGColorSpaceCreateDeviceRGB()
    // Decoupled local pixel buffer pool & last valid frame cache (zero-freeze on idle / Space switch)
    private let cacheLock = NSLock()
    private var bufferPool: CVPixelBufferPool?
    private var poolWidth: Int = 0
    private var poolHeight: Int = 0
    private var lastPixelBuffer: CVPixelBuffer?
    private var lastCompleteTime: TimeInterval = 0
    private var lastAnyCallbackTime: TimeInterval = 0
    private var lastRecoveryTime: TimeInterval = 0
    private var isRecovering: Bool = false
    private var frameGeneration: UInt64 = 0
    private var keepaliveTimer: DispatchSourceTimer?
    private var lastConfig: CaptureConfig?
    private var receivedAudioFrames: Bool = false
    // Per-second pipeline telemetry
    private var statsStartTime: TimeInterval = CACurrentMediaTime()
    private var statsCapFrames: Int = 0
    private var savedBrightness: [CGDirectDisplayID: Float] = [:]
    private let brightnessLock = NSLock()
    private var statsH264Bytes: Int = 0
    private var statsJpegFrames: Int = 0
    private var statsJpegBytes: Int = 0
    private var statsJpegEncMsSum: Double = 0
    private var lastJpegEncMs: Double = 0
    private var lastWidth: Int = 0
    private var lastHeight: Int = 0
    private var lastJpegWidth: Int = 0
    private var lastJpegHeight: Int = 0
    private var statsImmediateIDRs: Int = 0

    init(writer: FrameWriter) {
        self.writer = writer
        self.encoder = H264Encoder(writer: writer)
        super.init()
    }

    func listDisplays() -> [[String: Any]] {
        var count: UInt32 = 0
        CGGetActiveDisplayList(0, nil, &count)
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        CGGetActiveDisplayList(count, &ids, &count)
        let mainID = CGMainDisplayID()
        return ids.map { did in
            let bounds = CGDisplayBounds(did)
            let isBuiltin = CGDisplayIsBuiltin(did) != 0
            let name = isBuiltin ? "Built-in Display" : "External Display \(did)"
            return [
                "id": Int(did),
                "name": name,
                "width": Int(bounds.width),
                "height": Int(bounds.height),
                "primary": did == mainID,
                "builtin": isBuiltin,
                "can_dim": brightness.canChange(displayID: did),
                "brightness": brightness.get(displayID: did) as Any,
            ]
        }
    }

    func getBrightness(displayID: CGDirectDisplayID) -> [String: Any] {
        let can = brightness.canChange(displayID: displayID)
        let val = brightness.get(displayID: displayID)
        return [
            "event": "brightness",
            "display_id": Int(displayID),
            "can_dim": can,
            "value": val as Any,
        ]
    }

    func setBrightness(displayID: CGDirectDisplayID, value: Float) -> [String: Any] {
        guard brightness.canChange(displayID: displayID) else {
            return ["event": "brightness_set", "display_id": Int(displayID), "ok": false, "error": "cannot_dim"]
        }
        if value < 0.05 {
            guard let current = brightness.get(displayID: displayID) else {
                return ["event": "brightness_set", "display_id": Int(displayID), "ok": false, "error": "cannot_read_brightness"]
            }
            brightnessLock.withLock {
                if savedBrightness[displayID] == nil {
                    savedBrightness[displayID] = current
                }
            }
        } else {
            _ = brightnessLock.withLock {
                savedBrightness.removeValue(forKey: displayID)
            }
        }
        let ok = brightness.set(displayID: displayID, value: value)
        return [
            "event": "brightness_set",
            "display_id": Int(displayID),
            "ok": ok,
            "value": value,
        ]
    }

    func restoreAllBrightness() {
        let toRestore: [CGDirectDisplayID: Float] = brightnessLock.withLock {
            let copy = savedBrightness
            savedBrightness.removeAll()
            return copy
        }
        for (did, val) in toRestore {
            _ = brightness.set(displayID: did, value: val)
        }
    }

    func requestKeyframe() {
        encoder.requestKeyframe()
        videoQueue.async { [weak self] in
            guard let self else { return }
            let isRunning = self.configLock.withLock { self.running }
            guard isRunning else { return }
            let mode = self.configLock.withLock { self.config.videoMode }
            guard mode == "h264" || mode == "both" else { return }
            let (cached, sinceComplete, fps) = self.cacheLock.withLock {
                let elapsed = CACurrentMediaTime() - self.lastCompleteTime
                let f = max(1, self.configLock.withLock { self.config.fps })
                return (self.lastPixelBuffer, elapsed, f)
            }
            // When screen is static (SCK idle), immediately encode cached frame as IDR
            // so clients waiting on a keyframe never deadlock on the old app frame.
            if let cached, sinceComplete >= 0.03 {
                let nowPts = CMClockGetTime(CMClockGetHostTimeClock())
                let duration = CMTime(value: 1, timescale: CMTimeScale(fps))
                self.cacheLock.withLock { self.statsImmediateIDRs += 1 }
                self.encoder.encode(pixelBuffer: cached, pts: nowPts, duration: duration)
            }
        }
    }

    private func copyToLocalPool(_ src: CVPixelBuffer) -> CVPixelBuffer? {
        let w = CVPixelBufferGetWidth(src)
        let h = CVPixelBufferGetHeight(src)
        let fmt = CVPixelBufferGetPixelFormatType(src)

        var pool: CVPixelBufferPool?
        cacheLock.withLock {
            if self.bufferPool == nil || self.poolWidth != w || self.poolHeight != h {
                let poolAttrs: [CFString: Any] = [
                    kCVPixelBufferPoolMinimumBufferCountKey: 3,
                ]
                let pbAttrs: [CFString: Any] = [
                    kCVPixelBufferPixelFormatTypeKey: fmt,
                    kCVPixelBufferWidthKey: w,
                    kCVPixelBufferHeightKey: h,
                    kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
                ]
                var newPool: CVPixelBufferPool?
                if CVPixelBufferPoolCreate(nil, poolAttrs as CFDictionary, pbAttrs as CFDictionary, &newPool) == kCVReturnSuccess {
                    self.bufferPool = newPool
                    self.poolWidth = w
                    self.poolHeight = h
                }
            }
            pool = self.bufferPool
        }
        guard let pool else { return nil }
        var dstOpt: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &dstOpt) == kCVReturnSuccess, let dst = dstOpt else {
            return nil
        }

        CVPixelBufferLockBaseAddress(src, .readOnly)
        CVPixelBufferLockBaseAddress(dst, [])
        defer {
            CVPixelBufferUnlockBaseAddress(dst, [])
            CVPixelBufferUnlockBaseAddress(src, .readOnly)
        }

        if CVPixelBufferIsPlanar(src) {
            let planes = CVPixelBufferGetPlaneCount(src)
            for p in 0..<planes {
                guard let sBase = CVPixelBufferGetBaseAddressOfPlane(src, p),
                      let dBase = CVPixelBufferGetBaseAddressOfPlane(dst, p) else { continue }
                let sBpr = CVPixelBufferGetBytesPerRowOfPlane(src, p)
                let dBpr = CVPixelBufferGetBytesPerRowOfPlane(dst, p)
                let rows = CVPixelBufferGetHeightOfPlane(src, p)
                let copyBytes = min(sBpr, dBpr)
                for r in 0..<rows {
                    memcpy(dBase.advanced(by: r * dBpr), sBase.advanced(by: r * sBpr), copyBytes)
                }
            }
        } else {
            guard let sBase = CVPixelBufferGetBaseAddress(src),
                  let dBase = CVPixelBufferGetBaseAddress(dst) else { return nil }
            let sBpr = CVPixelBufferGetBytesPerRow(src)
            let dBpr = CVPixelBufferGetBytesPerRow(dst)
            let copyBytes = min(sBpr, dBpr)
            if sBpr == dBpr {
                memcpy(dBase, sBase, sBpr * h)
            } else {
                for r in 0..<h {
                    memcpy(dBase.advanced(by: r * dBpr), sBase.advanced(by: r * sBpr), copyBytes)
                }
            }
        }
        return dst
    }

    private func emitKeepaliveFromCache(expectedGen: UInt64? = nil) {
        let isRunning = configLock.withLock { running }
        guard isRunning else { return }
        let snap = configLock.withLock { (config.videoMode, max(1, config.fps)) }
        let (mode, fps) = snap
        guard mode == "h264" || mode == "both" else { return }
        let cached: CVPixelBuffer? = cacheLock.withLock {
            if let expectedGen, self.frameGeneration != expectedGen {
                return nil
            }
            return self.lastPixelBuffer
        }
        guard let cached else { return }
        let nowPts = CMClockGetTime(CMClockGetHostTimeClock())
        let duration = CMTime(value: 1, timescale: CMTimeScale(fps))
        encoder.encode(pixelBuffer: cached, pts: nowPts, duration: duration)
    }

    private func schedulePostChangeFlushes(gen: UInt64) {
        // Flush Safari iOS WebKit decoder after scene transitions settle so new app frames render immediately.
        for delayMs in [60, 180] {
            videoQueue.asyncAfter(deadline: .now() + .milliseconds(delayMs)) { [weak self] in
                self?.emitKeepaliveFromCache(expectedGen: gen)
            }
        }
    }

    private func startKeepaliveTimer() {
        stopKeepaliveTimer()
        let timer = DispatchSource.makeTimerSource(queue: videoQueue)
        timer.schedule(deadline: .now() + 1.0, repeating: 1.0)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            let isRunning = self.configLock.withLock { self.running }
            guard isRunning else { return }
            let now = CACurrentMediaTime()
            let (sinceComplete, sinceAny, shouldRecover, cfgOpt) = self.cacheLock.withLock {
                let sc = now - self.lastCompleteTime
                let sa = now - self.lastAnyCallbackTime
                let canRecover = !self.isRecovering && self.lastAnyCallbackTime > 0 && sa >= 2.5 && (now - self.lastRecoveryTime) >= 3.0
                if canRecover {
                    self.isRecovering = true
                    self.lastRecoveryTime = now
                }
                return (sc, sa, canRecover, self.lastConfig)
            }
            if sinceComplete >= 0.95 {
                self.emitKeepaliveFromCache()
            }
            if shouldRecover, let cfg = cfgOpt {
                self.writer.writeJSON(["event": "stream_recovering", "idle_sec": (sinceAny * 10).rounded() / 10])
                Task {
                    await self.startOrReconfigure(cfg)
                    self.cacheLock.withLock { self.isRecovering = false }
                    self.writer.writeJSON(["event": "stream_recovered"])
                }
            }
        }
        timer.resume()
        cacheLock.withLock { self.keepaliveTimer = timer }
    }

    private func stopKeepaliveTimer() {
        let t = cacheLock.withLock { () -> DispatchSourceTimer? in
            let current = self.keepaliveTimer
            self.keepaliveTimer = nil
            return current
        }
        t?.cancel()
    }

    func startOrReconfigure(_ newConfig: CaptureConfig) async {
        let needRestart = configLock.withLock {
            let restart = !running || config.displayID != newConfig.displayID || config.audio != newConfig.audio
            config = newConfig
            receivedAudioFrames = false
            return restart
        }

        if !needRestart, let stream {
            let bounds = CGDisplayBounds(newConfig.displayID)
            let w = max(320, Int((bounds.width * newConfig.scale).rounded()) & ~1)
            let h = max(200, Int((bounds.height * newConfig.scale).rounded()) & ~1)
            let scCfg = SCStreamConfiguration()
            scCfg.width = w
            scCfg.height = h
            scCfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(1, newConfig.fps)))
            scCfg.queueDepth = 4
            scCfg.showsCursor = newConfig.showCursor
            scCfg.pixelFormat = kCVPixelFormatType_32BGRA
            scCfg.capturesAudio = newConfig.audio
            scCfg.excludesCurrentProcessAudio = true
            scCfg.sampleRate = 48000
            scCfg.channelCount = 2
            encoder.configure(width: Int32(w), height: Int32(h), fps: newConfig.fps, bitrate: newConfig.bitrate)
            do {
                try await stream.updateConfiguration(scCfg)
                encoder.requestKeyframe()
                writer.writeJSON(["event": "reconfigured", "display_id": Int(newConfig.displayID), "width": w, "height": h, "fps": newConfig.fps])
                return
            } catch {
                // Fall through to full restart.
            }
        }

        await stop()

        guard CGPreflightScreenCaptureAccess() else {
            writer.writeJSON(["event": "error", "code": "no_screen_recording_permission", "message": "Screen Recording permission not granted"])
            return
        }

        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first(where: { $0.displayID == newConfig.displayID }) ?? content.displays.first else {
                writer.writeJSON(["event": "error", "code": "no_display", "message": "No active display found"])
                return
            }

            let filter = SCContentFilter(display: display, excludingWindows: [])
            let w = max(320, Int((Double(display.width) * newConfig.scale).rounded()) & ~1)
            let h = max(200, Int((Double(display.height) * newConfig.scale).rounded()) & ~1)

            let scCfg = SCStreamConfiguration()
            scCfg.width = w
            scCfg.height = h
            scCfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(1, newConfig.fps)))
            scCfg.queueDepth = 4
            scCfg.showsCursor = newConfig.showCursor
            scCfg.pixelFormat = kCVPixelFormatType_32BGRA
            scCfg.capturesAudio = newConfig.audio
            scCfg.excludesCurrentProcessAudio = true
            scCfg.sampleRate = 48000
            scCfg.channelCount = 2

            encoder.configure(width: Int32(w), height: Int32(h), fps: newConfig.fps, bitrate: newConfig.bitrate)

            let scStream = SCStream(filter: filter, configuration: scCfg, delegate: self)
            try scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: videoQueue)
            if newConfig.audio {
                try scStream.addStreamOutput(self, type: .audio, sampleHandlerQueue: audioQueue)
            }
            try await scStream.startCapture()

            configLock.withLock {
                self.stream = scStream
                self.running = true
            }
            let now = CACurrentMediaTime()
            cacheLock.withLock {
                self.lastConfig = newConfig
                self.lastAnyCallbackTime = now
                self.lastCompleteTime = now
            }
            startKeepaliveTimer()

            writer.writeJSON([
                "event": "started",
                "display_id": Int(display.displayID),
                "width": w,
                "height": h,
                "fps": newConfig.fps,
                "audio": newConfig.audio,
            ])
        } catch {
            writer.writeJSON(["event": "error", "code": "capture_start_failed", "message": error.localizedDescription])
        }
    }

    func stop() async {
        stopKeepaliveTimer()
        restoreAllBrightness()
        let active = configLock.withLock {
            let current = stream
            stream = nil
            running = false
            return current
        }
        cacheLock.withLock {
            self.lastPixelBuffer = nil
            self.bufferPool = nil
            self.poolWidth = 0
            self.poolHeight = 0
        }
        if let active {
            try? await active.stopCapture()
        }
        encoder.teardown()
    }

    func stream(_ stream: SCStream, didStopWithError error: any Error) {
        let ns = error as NSError
        let fallbackCfg: CaptureConfig? = configLock.withLock {
            if config.audio && !receivedAudioFrames {
                var next = config
                next.audio = false
                config.audio = false
                running = false
                return next
            }
            return nil
        }
        if let fallbackCfg {
            writer.writeJSON([
                "event": "audio_unavailable",
                "domain": ns.domain,
                "code": ns.code,
                "message": error.localizedDescription,
            ])
            Task { await self.startOrReconfigure(fallbackCfg) }
            return
        }
        writer.writeJSON([
            "event": "stream_stopped",
            "domain": ns.domain,
            "code": ns.code,
            "message": error.localizedDescription,
        ])
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType) {
        guard CMSampleBufferDataIsReady(sampleBuffer) else { return }

        switch outputType {
        case .screen:
            handleVideoSample(sampleBuffer)
        case .audio:
            handleAudioSample(sampleBuffer)
        case .microphone:
            break
        @unknown default:
            break
        }
    }

    private func handleVideoSample(_ sampleBuffer: CMSampleBuffer) {
        let now = CACurrentMediaTime()
        cacheLock.withLock { self.lastAnyCallbackTime = now }

        // Check SCStreamFrameInfo.status — ignore .idle/.blank/.stopped so we never poison cache.
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let first = attachments.first,
           let rawStatus = first[.status] as? Int,
           let status = SCFrameStatus(rawValue: rawStatus) {
            if status != .complete && status != .started {
                return
            }
        }

        guard let rawPB = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        // Decouple from ScreenCaptureKit's IOSurface pool so VideoToolbox never stalls SCK.
        let pixelBuffer = copyToLocalPool(rawPB) ?? rawPB
        let gen = cacheLock.withLock { () -> UInt64 in
            self.lastPixelBuffer = pixelBuffer
            self.lastCompleteTime = now
            self.frameGeneration &+= 1
            return self.frameGeneration
        }

        let snap = configLock.withLock {
            (config.videoMode, config.jpegQuality, config.jpegScale, max(1, config.jpegFps), max(1, config.fps))
        }
        let (mode, jpegQuality, jpegScale, jpegFps, fps) = snap
        let rawW = CVPixelBufferGetWidth(pixelBuffer)
        let rawH = CVPixelBufferGetHeight(pixelBuffer)
        lastWidth = rawW
        lastHeight = rawH
        statsCapFrames += 1

        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let ptsUs: UInt64 = pts.isValid && !pts.isIndefinite ? UInt64(max(0.0, CMTimeGetSeconds(pts) * 1_000_000.0)) : 0

        if mode == "h264" || mode == "both" {
            let duration = CMTime(value: 1, timescale: CMTimeScale(fps))
            encoder.encode(pixelBuffer: pixelBuffer, pts: pts, duration: duration)
            schedulePostChangeFlushes(gen: gen)
        }

        if mode == "jpeg" || mode == "both" {
            let nowJpeg = CACurrentMediaTime()
            if nowJpeg - lastJpegTime >= (1.0 / Double(jpegFps)) {
                lastJpegTime = nowJpeg
                let t0 = CACurrentMediaTime()
                var ciImage = CIImage(cvPixelBuffer: pixelBuffer)
                let curScale = configLock.withLock { config.scale }
                let relScale = jpegScale / max(0.1, curScale)
                if relScale < 0.96 {
                    ciImage = ciImage.transformed(by: CGAffineTransform(scaleX: relScale, y: relScale))
                    lastJpegWidth = Int((Double(rawW) * relScale).rounded())
                    lastJpegHeight = Int((Double(rawH) * relScale).rounded())
                } else {
                    lastJpegWidth = rawW
                    lastJpegHeight = rawH
                }
                let opts: [CIImageRepresentationOption: Any] = [
                    kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: jpegQuality
                ]
                if let jpeg = ciContext.jpegRepresentation(of: ciImage, colorSpace: colorSpace, options: opts) {
                    let encMs = (CACurrentMediaTime() - t0) * 1000.0
                    lastJpegEncMs = encMs
                    statsJpegFrames += 1
                    statsJpegBytes += jpeg.count
                    statsJpegEncMsSum += encMs
                    writer.write(type: .jpegFrame, ptsUs: ptsUs, payload: jpeg)
                }
            }
        }

        let nowStats = CACurrentMediaTime()
        let elapsed = nowStats - statsStartTime
        if elapsed >= 1.0 {
            let capFps = Double(statsCapFrames) / elapsed
            let jpegFpsOut = Double(statsJpegFrames) / elapsed
            let jpegKbps = Double(statsJpegBytes * 8) / elapsed / 1000.0
            let avgJpegEnc = statsJpegFrames > 0 ? (statsJpegEncMsSum / Double(statsJpegFrames)) : 0.0
            let h264Enc = encoder.consumeLastEncodeMs()
            let immIdr = cacheLock.withLock { () -> Int in
                let c = self.statsImmediateIDRs
                self.statsImmediateIDRs = 0
                return c
            }
            writer.writeJSON([
                "event": "stats",
                "cap_fps": (capFps * 10).rounded() / 10,
                "jpeg_fps": (jpegFpsOut * 10).rounded() / 10,
                "jpeg_kbps": jpegKbps.rounded(),
                "jpeg_enc_ms": (avgJpegEnc * 100).rounded() / 100,
                "h264_enc_ms": (h264Enc * 100).rounded() / 100,
                "width": lastWidth,
                "height": lastHeight,
                "jpeg_width": lastJpegWidth,
                "jpeg_height": lastJpegHeight,
                "last_jpeg_enc_ms": (lastJpegEncMs * 100).rounded() / 100,
                "immediate_idrs": immIdr,
            ])
            statsStartTime = nowStats
            statsCapFrames = 0
            statsH264Bytes = 0
            statsJpegFrames = 0
            statsJpegBytes = 0
            statsJpegEncMsSum = 0
        }
    }

    private func handleAudioSample(_ sampleBuffer: CMSampleBuffer) {
        configLock.withLock { receivedAudioFrames = true }
        guard let fmtDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(fmtDesc) else { return }
        let asbd = asbdPtr.pointee
        let frames = CMSampleBufferGetNumSamples(sampleBuffer)
        if frames <= 0 { return }

        guard let blockBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return }
        var totalLen = 0
        var rawPtr: UnsafeMutablePointer<Int8>?
        guard CMBlockBufferGetDataPointer(blockBuffer, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &totalLen, dataPointerOut: &rawPtr) == noErr,
              let rawPtr, totalLen > 0 else { return }

        let channels = Int(asbd.mChannelsPerFrame)
        let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        let isNonInterleaved = (asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0

        // Convert to interleaved 16-bit PCM stereo (or mono duplicated to stereo).
        let outChannels = 2
        var pcm = Data(capacity: frames * outChannels * 2)

        if isFloat && asbd.mBitsPerChannel == 32 {
            let floats = rawPtr.withMemoryRebound(to: Float.self, capacity: totalLen / 4) { $0 }
            let stride = isNonInterleaved ? frames : 1
            for i in 0..<frames {
                for ch in 0..<outChannels {
                    let srcCh = min(ch, max(0, channels - 1))
                    let sampleIdx = isNonInterleaved ? (srcCh * stride + i) : (i * channels + srcCh)
                    let f = sampleIdx < (totalLen / 4) ? floats[sampleIdx] : 0.0
                    let clamped = max(-1.0, min(1.0, f))
                    var s16 = Int16(clamped * 32767.0).littleEndian
                    withUnsafeBytes(of: &s16) { pcm.append(contentsOf: $0) }
                }
            }
        } else if asbd.mBitsPerChannel == 16 && !isFloat {
            pcm.append(Data(bytes: rawPtr, count: totalLen))
        } else {
            return
        }

        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let ptsUs: UInt64 = pts.isValid && !pts.isIndefinite ? UInt64(max(0.0, CMTimeGetSeconds(pts) * 1_000_000.0)) : 0
        writer.write(type: .audioPCM, ptsUs: ptsUs, payload: pcm)
    }
}

// MARK: - CLI Entry

func handleOneShotListDisplays() {
    let writer = FrameWriter()
    let engine = CaptureEngine(writer: writer)
    let displays = engine.listDisplays()
    if let data = try? JSONSerialization.data(withJSONObject: ["displays": displays], options: []),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    }
}

if CommandLine.arguments.contains("--list-displays") {
    handleOneShotListDisplays()
    exit(0)
}

if CommandLine.arguments.contains("--probe-permissions") {
    let payload: [String: Any] = [
        "accessibility": AXIsProcessTrusted(),
        "screen_recording": CGPreflightScreenCaptureAccess(),
    ]
    if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    exit(0)
}

let writer = FrameWriter()
let engine = CaptureEngine(writer: writer)
writer.writeJSON(["event": "ready", "screen_recording": CGPreflightScreenCaptureAccess(), "displays": engine.listDisplays()])

let runningLock = NSLock()
var keepRunning = true

signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)

let sigTermSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
sigTermSrc.setEventHandler {
    Task {
        await engine.stop()
        exit(0)
    }
}
sigTermSrc.resume()

let sigIntSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global())
sigIntSrc.setEventHandler {
    Task {
        await engine.stop()
        exit(0)
    }
}
sigIntSrc.resume()

DispatchQueue.global(qos: .userInitiated).async {
    while let line = readLine(strippingNewline: true) {
        guard !line.isEmpty,
              let data = line.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let cmd = json["cmd"] as? String else {
            continue
        }

        switch cmd {
        case "list_displays":
            writer.writeJSON(["event": "displays", "displays": engine.listDisplays()])

        case "request_keyframe":
            engine.requestKeyframe()

        case "get_brightness":
            let did = CGDirectDisplayID((json["display_id"] as? Int) ?? Int(CGMainDisplayID()))
            writer.writeJSON(engine.getBrightness(displayID: did))

        case "set_brightness":
            let did = CGDirectDisplayID((json["display_id"] as? Int) ?? Int(CGMainDisplayID()))
            let val = Float((json["value"] as? Double) ?? 1.0)
            writer.writeJSON(engine.setBrightness(displayID: did, value: val))

        case "configure":
            var cfg = CaptureConfig()
            if let v = json["display_id"] as? Int { cfg.displayID = CGDirectDisplayID(v) }
            if let v = json["fps"] as? Int { cfg.fps = max(1, min(60, v)) }
            if let v = json["bitrate"] as? Int { cfg.bitrate = max(250_000, min(20_000_000, v)) }
            if let v = json["scale"] as? Double { cfg.scale = max(0.25, min(1.0, v)) }
            if let v = json["jpeg_scale"] as? Double { cfg.jpegScale = max(0.25, min(1.0, v)) }
            if let v = json["jpeg_quality"] as? Double { cfg.jpegQuality = max(0.1, min(0.95, v)) }
            if let v = json["jpeg_fps"] as? Int { cfg.jpegFps = max(1, min(30, v)) }
            if let v = json["video_mode"] as? String { cfg.videoMode = v }
            if let v = json["audio"] as? Bool { cfg.audio = v }
            if let v = json["show_cursor"] as? Bool { cfg.showCursor = v }
            Task { await engine.startOrReconfigure(cfg) }

        case "stop":
            runningLock.lock()
            keepRunning = false
            runningLock.unlock()
            Task {
                await engine.stop()
                exit(0)
            }
            return

        default:
            writer.writeJSON(["event": "error", "message": "Unknown cmd: \(cmd)"])
        }
    }

    // EOF on stdin -> stop cleanly
    Task {
        await engine.stop()
        exit(0)
    }
}

while true {
    runningLock.lock()
    let alive = keepRunning
    runningLock.unlock()
    if !alive { break }
    RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.25))
}
