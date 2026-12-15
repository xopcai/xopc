import Darwin
import Foundation
import IOKit.ps

private let helperVersion = "1"
private let socketPath = "/var/run/ai.xopc.sleep-helper.sock"
private let leasePath = "/var/run/ai.xopc.sleep-helper.lease"
private let pmsetPath = "/usr/bin/pmset"
private let solLocal: Int32 = 0
private let localPeerPid: Int32 = 0x002

private let stateQueue = DispatchQueue(label: "ai.xopc.sleep-helper.state")
private var activeOwnerPid: pid_t = 0
private var activeOwnerUid: uid_t = 0
private var leaseActive = false
private var priorDisableSleep = false
private var serverFd: Int32 = -1

private func isOnACPower() -> Bool {
    guard let snapshot = IOPSCopyPowerSourcesInfo()?.takeRetainedValue() else {
        return true
    }
    // IOPSGetProvidingPowerSourceType follows the CoreFoundation Get Rule (non-owning).
    guard let sourceType = IOPSGetProvidingPowerSourceType(snapshot)?.takeUnretainedValue() as String? else {
        return true
    }
    return sourceType != (kIOPMBatteryPowerKey as String) && sourceType != (kIOPMUPSPowerKey as String)
}

private func runPmset(_ arguments: [String]) -> (status: Int32, output: String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: pmsetPath)
    process.arguments = arguments
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    do {
        try process.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, String(data: data, encoding: .utf8) ?? "")
    } catch {
        return (-1, "")
    }
}

private func setDisableSleep(_ disabled: Bool) -> Bool {
    let result = runPmset(["-a", "disablesleep", disabled ? "1" : "0"])
    return result.status == 0
}

private func readDisableSleep() -> Bool {
    let result = runPmset(["-g"])
    guard result.status == 0 else { return false }
    for rawLine in result.output.split(separator: "\n") {
        let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
        if trimmed.hasPrefix("SleepDisabled") {
            let parts = trimmed.split(whereSeparator: { $0 == " " || $0 == "\t" })
            if parts.count >= 2 && parts[1] == "1" {
                return true
            }
            return false
        }
    }
    return false
}

private func isProcessAlive(_ pid: pid_t) -> Bool {
    if pid <= 1 { return false }
    if kill(pid, 0) == 0 { return true }
    return errno == EPERM
}

private func writeLeaseMarker(pid: pid_t, prior: Bool) {
    let content = "\(pid):\(prior ? 1 : 0)\n"
    try? content.write(toFile: leasePath, atomically: true, encoding: .utf8)
}

private func readLeaseShouldRestoreToZero() -> Bool {
    guard let raw = try? String(contentsOfFile: leasePath, encoding: .utf8) else {
        return false
    }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return false }
    if let colonIndex = trimmed.lastIndex(of: ":") {
        let priorFlag = trimmed[trimmed.index(after: colonIndex)...]
        return priorFlag == "0"
    }
    // Legacy single-PID lease files defaulted to restoring disablesleep=0.
    return true
}

private func removeLeaseMarker() {
    try? FileManager.default.removeItem(atPath: leasePath)
}

private func releaseLease() {
    let shouldRestoreToZero = leaseActive ? !priorDisableSleep : readLeaseShouldRestoreToZero()
    activeOwnerPid = 0
    activeOwnerUid = 0
    leaseActive = false
    priorDisableSleep = false
    if shouldRestoreToZero {
        _ = setDisableSleep(false)
    }
    removeLeaseMarker()
}

private func recoverStaleLeaseOnStartup() {
    if FileManager.default.fileExists(atPath: leasePath) {
        if readLeaseShouldRestoreToZero() {
            _ = setDisableSleep(false)
        }
        removeLeaseMarker()
    }
}

private func peerCredentials(for fd: Int32) -> (pid: pid_t, uid: uid_t, valid: Bool) {
    var pid: pid_t = 0
    var size = socklen_t(MemoryLayout<pid_t>.size)
    let pidRc = withUnsafeMutablePointer(to: &pid) { ptr in
        getsockopt(fd, solLocal, localPeerPid, ptr, &size)
    }
    var uid: uid_t = 0
    var gid: gid_t = 0
    let eidRc = getpeereid(fd, &uid, &gid)
    return (pid, uid, pidRc == 0 && eidRc == 0 && pid > 1)
}

private func canMutateActiveLease(clientPid: pid_t, clientUid: uid_t) -> Bool {
    guard leaseActive && activeOwnerPid != clientPid && isProcessAlive(activeOwnerPid) else {
        return true
    }
    return clientUid == activeOwnerUid || clientUid == 0
}

private func handleCommand(_ raw: String, peer: (pid: pid_t, uid: uid_t, valid: Bool)) -> String {
    let command = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    switch command {
    case "VERSION":
        return "OK VERSION \(helperVersion)\n"
    case "STATUS":
        let onAc = isOnACPower() ? 1 : 0
        let disabled = readDisableSleep() ? 1 : 0
        let active = leaseActive ? 1 : 0
        return "OK STATUS active=\(active) ownerPid=\(activeOwnerPid) onAc=\(onAc) disablesleep=\(disabled)\n"
    case "ENABLE":
        guard peer.valid else {
            return "ERR INVALID_PEER\n"
        }
        guard canMutateActiveLease(clientPid: peer.pid, clientUid: peer.uid) else {
            return "ERR PERMISSION_DENIED\n"
        }
        if !isOnACPower() {
            if leaseActive {
                releaseLease()
            }
            return "ERR ON_BATTERY\n"
        }
        let prior = leaseActive ? priorDisableSleep : readDisableSleep()
        writeLeaseMarker(pid: peer.pid, prior: prior)
        guard setDisableSleep(true) else {
            if !leaseActive {
                removeLeaseMarker()
            }
            return "ERR PMSET_FAILED\n"
        }
        activeOwnerPid = peer.pid
        activeOwnerUid = peer.uid
        priorDisableSleep = prior
        leaseActive = true
        return "OK ENABLED\n"
    case "DISABLE":
        guard peer.valid else {
            return "ERR INVALID_PEER\n"
        }
        guard canMutateActiveLease(clientPid: peer.pid, clientUid: peer.uid) else {
            return "ERR PERMISSION_DENIED\n"
        }
        releaseLease()
        return "OK DISABLED\n"
    default:
        return "ERR UNKNOWN_COMMAND\n"
    }
}

private func configureClientSocketTimeouts(_ fd: Int32) {
    var tv = timeval(tv_sec: 2, tv_usec: 0)
    withUnsafePointer(to: &tv) { ptr in
        _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, ptr, socklen_t(MemoryLayout<timeval>.size))
        _ = setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, ptr, socklen_t(MemoryLayout<timeval>.size))
    }
}

private func readOnce(_ fd: Int32, buffer: inout [UInt8]) -> Int {
    while true {
        let count = read(fd, &buffer, buffer.count - 1)
        if count < 0 && errno == EINTR { continue }
        return count
    }
}

private func writeAll(_ fd: Int32, text: String) {
    let bytes = Array(text.utf8)
    bytes.withUnsafeBytes { rawBuffer in
        guard let base = rawBuffer.baseAddress else { return }
        var sent = 0
        while sent < bytes.count {
            let n = write(fd, base.advanced(by: sent), bytes.count - sent)
            if n < 0 && errno == EINTR { continue }
            if n <= 0 { break }
            sent += n
        }
    }
}

private func serveClient(_ clientFd: Int32) {
    defer { close(clientFd) }
    configureClientSocketTimeouts(clientFd)
    let peer = peerCredentials(for: clientFd)

    var buffer = [UInt8](repeating: 0, count: 256)
    let count = readOnce(clientFd, buffer: &buffer)
    guard count > 0 else { return }
    let request = String(decoding: buffer[0..<count], as: UTF8.self)
    let firstLine = request.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? ""

    let response = stateQueue.sync {
        handleCommand(firstLine, peer: peer)
    }
    writeAll(clientFd, text: response)
}

private func bindServerSocket() -> Int32 {
    unlink(socketPath)
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else {
        fputs("xopc-sleep-helper: socket() failed: \(errno)\n", stderr)
        exit(1)
    }

    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = Array(socketPath.utf8)
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard pathBytes.count < maxLen else {
        close(fd)
        fputs("xopc-sleep-helper: socket path too long\n", stderr)
        exit(1)
    }
    withUnsafeMutablePointer(to: &addr.sun_path) { sunPathPtr in
        sunPathPtr.withMemoryRebound(to: UInt8.self, capacity: maxLen) { dst in
            for i in 0..<pathBytes.count {
                dst[i] = pathBytes[i]
            }
            dst[pathBytes.count] = 0
        }
    }

    let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
    let bindResult = withUnsafePointer(to: &addr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
            bind(fd, sockPtr, addrLen)
        }
    }
    guard bindResult == 0 else {
        let err = errno
        close(fd)
        fputs("xopc-sleep-helper: bind() failed: \(err)\n", stderr)
        exit(1)
    }

    chmod(socketPath, 0o666)
    guard listen(fd, 16) == 0 else {
        let err = errno
        close(fd)
        unlink(socketPath)
        fputs("xopc-sleep-helper: listen() failed: \(err)\n", stderr)
        exit(1)
    }
    return fd
}

private func installSignalHandlers() -> [DispatchSourceSignal] {
    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)
    signal(SIGPIPE, SIG_IGN)

    var sources: [DispatchSourceSignal] = []
    for sig in [SIGTERM, SIGINT] {
        let source = DispatchSource.makeSignalSource(signal: sig, queue: stateQueue)
        source.setEventHandler {
            releaseLease()
            if serverFd >= 0 {
                close(serverFd)
                serverFd = -1
            }
            unlink(socketPath)
            exit(0)
        }
        source.resume()
        sources.append(source)
    }
    return sources
}

private func startWatchdogTimer() -> DispatchSourceTimer {
    let timer = DispatchSource.makeTimerSource(queue: stateQueue)
    timer.schedule(deadline: .now() + 2.0, repeating: 2.0, leeway: .milliseconds(250))
    timer.setEventHandler {
        guard leaseActive else { return }
        if !isProcessAlive(activeOwnerPid) || !isOnACPower() {
            releaseLease()
        }
    }
    timer.resume()
    return timer
}

if CommandLine.arguments.contains("--version") {
    print(helperVersion)
    exit(0)
}

stateQueue.sync {
    recoverStaleLeaseOnStartup()
}

let signalSources = installSignalHandlers()
let watchdogTimer = startWatchdogTimer()
_ = (signalSources, watchdogTimer)

serverFd = bindServerSocket()

DispatchQueue.global(qos: .userInitiated).async {
    while true {
        let clientFd = accept(serverFd, nil, nil)
        if clientFd < 0 {
            if errno == EINTR { continue }
            break
        }
        DispatchQueue.global(qos: .userInitiated).async {
            serveClient(clientFd)
        }
    }
}

dispatchMain()
