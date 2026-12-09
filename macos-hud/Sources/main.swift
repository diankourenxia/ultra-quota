import AppKit
import Combine
import Network
import SwiftUI

// MARK: - API & Local Models

struct QuotaApiResponse: Decodable {
    let ok: Bool?
    let skipped: Bool?
    let reason: String?
    let error: String?
    let results: [QuotaSyncItem]?
    let quota: QuotaReport?
    let advice: PushedAdvicePayload?
    let tasks: PushedTasksPayload?
}

struct PushedAdvicePayload: Decodable {
    let headlineTip: String?
    let headlineActionLabel: String?
    let headlineActionType: String?
    let headlineSeverity: String?
    let bestChannel: PushedBestChannel?
    let items: [PushedAdviceItem]?
}

struct PushedBestChannel: Decodable {
    let runner: String?
    let summary: String?
}

struct PushedAdviceItem: Decodable, Identifiable {
    let id: String
    let severity: String?
    let tag: String?
    let title: String?
    let detail: String?
    let actionLabel: String?
    let actionType: String?
}

struct PushedTasksPayload: Decodable {
    let colab: PushedColabState?
    let summary: PushedTaskSummary?
    let jobs: [PushedTaskItem]?
}

struct PushedColabState: Decodable {
    let isConnected: Bool?
    let comfyUrl: String?
    let statusText: String?
}

struct PushedTaskSummary: Decodable {
    let total: Int?
    let queued: Int?
    let running: Int?
    let completed: Int?
    let error: Int?
    let todayCompleted: Int?
    let totalCuRecorded: Double?
    let totalFlowCreditsRecorded: Double?
}

struct PushedTaskUsage: Decodable {
    let poolId: String?
    let amount: Double?
    let unit: String?
    let method: String?
}

struct PushedTaskItem: Decodable, Identifiable {
    let id: String
    let runner: String?
    let mode: String?
    let label: String?
    let status: String?
    let statusText: String?
    let elapsedSec: Int?
    let usageRecorded: PushedTaskUsage?
}

struct QuotaSyncItem: Decodable, Identifiable {
    let sourceId: String
    let ok: Bool
    let poolId: String?
    let account: String?
    let balance: Double?
    let unit: String?
    let deltaRecorded: Double?
    let error: String?

    var id: String { sourceId }
}

struct QuotaSettingsBlob: Decodable {
    let autoSyncIntervalMinutes: Int?
}

struct QuotaReport: Decodable {
    let todayKey: String?
    let monthKey: String?
    let accounts: [String]?
    let autoSyncIntervalMinutes: Int?
    let settings: QuotaSettingsBlob?
    let lastSyncAt: Double?
    let activeSessionWarning: String?
    let pools: [PoolReport]?

    var effectiveAutoSyncMinutes: Int {
        autoSyncIntervalMinutes ?? settings?.autoSyncIntervalMinutes ?? 0
    }
}

struct PoolReport: Decodable, Identifiable {
    let pool: QuotaPool
    let today: PeriodStats
    let month: PeriodStats
    let account: AccountSummary
    let dailyChart7: [DailyChartPoint]?
    let dailyRows: [DailyRow]?
    let monthlyRows: [MonthlyRow]?
    let recentEvents: [QuotaEvent]?

    var id: String { pool.id }
}

struct QuotaPool: Decodable {
    let id: String
    let name: String
    let unit: String
    let builtin: Bool?
    let syncSource: String?
    let account: String?
    let balance: Double?
    let dailyLimit: Double?
    let monthlyLimit: Double?
    let lastSyncedAt: Double?
    let meta: PoolMeta?
}

struct PoolMeta: Decodable {
    let plan: String?
    let burnRatePerHour: Double?
    let activeSessions: Double?
    let resetAt: String?
    let usedGb: Double?
    let totalGb: Double?
    let tierCapUsd: Double?
    let billingAccountId: String?
    let model: String?
    let zeroCredit: Bool?
    var originalCreditsUsd: Double? = nil
    var creditsUsedUsd: Double? = nil
    var creditEndDate: String? = nil
    var creditName: String? = nil
    var creditSource: String? = nil
}

struct PeriodStats: Decodable {
    let dateKey: String?
    let monthKey: String?
    let used: Double
    let topup: Double?
    let limit: Double
    let remaining: Double?
    let signedRemaining: Double?
    let percentUsed: Int
    let overBudget: Bool
    let daysRemaining: Int?
    let avgDailyUsed: Double?
}

struct AccountSummary: Decodable {
    let balance: Double?
    let avg7Daily: Double?
    let estimatedDaysLeft: Double?
}

struct DailyChartPoint: Decodable, Identifiable {
    let dateKey: String
    let shortLabel: String
    let used: Double
    let limit: Double?
    let remaining: Double?

    var id: String { dateKey }
}

struct DailyRow: Decodable, Identifiable {
    let dateKey: String
    let used: Double
    let limit: Double
    let signedRemaining: Double?
    let percentUsed: Int
    let overBudget: Bool

    var id: String { dateKey }
}

struct MonthlyRow: Decodable, Identifiable {
    let monthKey: String
    let used: Double
    let limit: Double
    let signedRemaining: Double?
    let percentUsed: Int
    let overBudget: Bool
    let activeDays: Int?
    let avgPerActiveDay: Double?

    var id: String { monthKey }
}

struct QuotaEvent: Decodable, Identifiable {
    let id: String
    let poolId: String
    let kind: String
    let amount: Double
    let source: String?
    let note: String?
    let ts: Double?
}

struct AccountGroup: Identifiable {
    let id: String
    let title: String
    let items: [PoolReport]
}

// MARK: - Disk fallback reader (~/.wodeappx/workbench-state.json)

private struct DiskWorkbenchState: Decodable {
    let quota: DiskQuotaBlob?
}

private struct DiskQuotaBlob: Decodable {
    let autoSyncIntervalMinutes: Int?
    let lastSyncAt: Double?
    let activeSessionWarning: String?
    let pools: [QuotaPool]?
}

// MARK: - Standalone Chrome Extension Local Push Server (127.0.0.1:17890)

final class LocalPushServer {
    static let portNumber: UInt16 = 17890
    static let cachePath: String = (NSHomeDirectory() as NSString).appendingPathComponent(".ultraquota/latest-report.json")

    private let queue = DispatchQueue(label: "cn.wodeapp.ultra-quota-hud.push")
    private var listener: NWListener?
    private let onPush: @Sendable (QuotaReport, PushedTasksPayload?, PushedAdvicePayload?) -> Void

    init(onPush: @escaping @Sendable (QuotaReport, PushedTasksPayload?, PushedAdvicePayload?) -> Void) {
        self.onPush = onPush
    }

    func start() {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = NWEndpoint.hostPort(
            host: .ipv4(.loopback),
            port: NWEndpoint.Port(rawValue: Self.portNumber)!
        )
        guard let listener = try? NWListener(using: params) else { return }
        self.listener = listener
        listener.newConnectionHandler = { [weak self] conn in
            self?.handleConnection(conn)
        }
        listener.start(queue: queue)
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }

    private func handleConnection(_ conn: NWConnection) {
        conn.start(queue: queue)
        receiveLoop(conn: conn, buffer: Data(), sentContinue: false)
    }

    private func receiveLoop(conn: NWConnection, buffer: Data, sentContinue: Bool) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self else {
                conn.cancel()
                return
            }
            if error != nil {
                conn.cancel()
                return
            }
            var acc = buffer
            if let data, !data.isEmpty {
                acc.append(data)
            }
            if acc.count > 2 * 1024 * 1024 {
                self.sendResponse(conn: conn, status: "413 Payload Too Large", body: "{\"ok\":false,\"error\":\"payload too large\"}")
                return
            }

            let sep = Data("\r\n\r\n".utf8)
            if let headerRange = acc.range(of: sep) {
                let headerData = acc[..<headerRange.lowerBound]
                let bodyStart = headerRange.upperBound
                let headerText = String(data: headerData, encoding: .utf8) ?? ""
                let lines = headerText.components(separatedBy: "\r\n")
                let reqParts = (lines.first ?? "").split(separator: " ")
                let method = reqParts.count > 0 ? String(reqParts[0]).uppercased() : "GET"
                let path = reqParts.count > 1 ? String(reqParts[1]) : "/"

                var contentLength = 0
                var wantsContinue = false
                for line in lines.dropFirst() {
                    if let colon = line.firstIndex(of: ":") {
                        let k = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                        let v = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces).lowercased()
                        if k == "content-length", let n = Int(v), n >= 0 {
                            contentLength = n
                        } else if k == "expect", v.contains("100-continue") {
                            wantsContinue = true
                        }
                    }
                }

                let bodyCount = acc.count - bodyStart
                if bodyCount < contentLength {
                    if wantsContinue && !sentContinue {
                        let cont = Data("HTTP/1.1 100 Continue\r\n\r\n".utf8)
                        conn.send(content: cont, completion: .contentProcessed { _ in })
                        if !isComplete {
                            self.receiveLoop(conn: conn, buffer: acc, sentContinue: true)
                            return
                        }
                    } else if !isComplete {
                        self.receiveLoop(conn: conn, buffer: acc, sentContinue: sentContinue)
                        return
                    }
                }

                let bodyData = contentLength > 0
                    ? acc[bodyStart..<min(acc.count, bodyStart + contentLength)]
                    : Data()
                self.route(conn: conn, method: method, path: path, body: Data(bodyData))
                return
            }

            if isComplete {
                conn.cancel()
            } else {
                self.receiveLoop(conn: conn, buffer: acc, sentContinue: sentContinue)
            }
        }
    }

    private func route(conn: NWConnection, method: String, path: String, body: Data) {
        let cleanPath = path.split(separator: "?").first.map(String.init) ?? path
        if method == "OPTIONS" {
            sendResponse(conn: conn, status: "204 No Content", body: "")
            return
        }
        if method == "GET" && (cleanPath == "/health" || cleanPath == "/") {
            sendResponse(conn: conn, status: "200 OK", body: "{\"ok\":true,\"service\":\"UltraQuotaHUD\",\"port\":\(Self.portNumber)}")
            return
        }
        if method == "POST" && cleanPath == "/push" {
            let decoder = JSONDecoder()
            var decodedReport: QuotaReport?
            var decodedTasks: PushedTasksPayload?
            var decodedAdvice: PushedAdvicePayload?
            var persistData: Data = body

            if let env = try? decoder.decode(QuotaApiResponse.self, from: body), let q = env.quota {
                decodedReport = q
                decodedTasks = env.tasks
                decodedAdvice = env.advice
            } else if let direct = try? decoder.decode(QuotaReport.self, from: body) {
                decodedReport = direct
                var wrapped = Data("{\"ok\":true,\"quota\":".utf8)
                wrapped.append(body)
                wrapped.append(Data("}".utf8))
                persistData = wrapped
            }

            guard let report = decodedReport else {
                sendResponse(conn: conn, status: "400 Bad Request", body: "{\"ok\":false,\"error\":\"invalid quota report json\"}")
                return
            }

            Self.persistCache(persistData)
            onPush(report, decodedTasks, decodedAdvice)
            let count = report.pools?.count ?? 0
            sendResponse(conn: conn, status: "200 OK", body: "{\"ok\":true,\"pools\":\(count)}")
            return
        }
        sendResponse(conn: conn, status: "404 Not Found", body: "{\"ok\":false,\"error\":\"not found\"}")
    }

    private static func persistCache(_ data: Data) {
        let url = URL(fileURLWithPath: cachePath)
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
    }

    private func sendResponse(conn: NWConnection, status: String, body: String) {
        let bodyData = Data(body.utf8)
        let headers = [
            "HTTP/1.1 \(status)",
            "Content-Type: application/json; charset=utf-8",
            "Content-Length: \(bodyData.count)",
            "Access-Control-Allow-Origin: *",
            "Access-Control-Allow-Headers: content-type",
            "Access-Control-Allow-Methods: GET,POST,OPTIONS",
            "Connection: close",
            "",
            ""
        ].joined(separator: "\r\n")
        var resp = Data(headers.utf8)
        resp.append(bodyData)
        conn.send(content: resp, completion: .contentProcessed { _ in
            conn.cancel()
        })
    }
}

// MARK: - Tabs & Store

enum QuotaHUDTab: String, CaseIterable {
    case overview = "余量"
    case call = "调用"
    case ledger = "日/月"
    case actions = "记账"
}

enum LedgerPeriod: String, CaseIterable {
    case daily = "按日"
    case monthly = "按月"
    case events = "流水"
}

@MainActor
final class QuotaStore: ObservableObject {
    private static let kPinKey = "ultraquota.isAlwaysOnTop"
    private static let kSelectedPoolKey = "ultraquota.selectedPoolId"

    @Published var isExpanded: Bool = false
    @Published var isAlwaysOnTop: Bool = true {
        didSet { UserDefaults.standard.set(isAlwaysOnTop, forKey: Self.kPinKey) }
    }
    @Published var selectedTab: QuotaHUDTab = .overview
    @Published var selectedPoolId: String = "colab_cu" {
        didSet {
            if !selectedPoolId.isEmpty {
                UserDefaults.standard.set(selectedPoolId, forKey: Self.kSelectedPoolKey)
            }
        }
    }
    @Published var selectedAccountFilter: String = ""
    @Published var ledgerPeriod: LedgerPeriod = .daily
    @Published var collapsedAccountIds: Set<String> = []

    @Published var report: QuotaReport? = nil
    @Published var tasks: PushedTasksPayload? = nil
    @Published var advice: PushedAdvicePayload? = nil
    @Published var activeApiBase: String = ""
    @Published var sourceLabel: String = "连接中…"
    @Published var isOnline: Bool = false
    @Published var isFetching: Bool = false
    @Published var isSyncing: Bool = false
    @Published var isStartingColab: Bool = false
    @Published var isStoppingColab: Bool = false
    @Published var statusNote: String? = nil

    // Quick record form state
    @Published var recordKind: String = "calibrate"
    @Published var recordAmountText: String = ""
    @Published var recordNoteText: String = ""
    @Published var newPoolName: String = ""
    @Published var newPoolUnit: String = "USD"
    @Published var newPoolBalance: String = ""
    @Published var newPoolDaily: String = "5"
    @Published var newPoolMonthly: String = "50"

    private let candidateBases = [
        "http://127.0.0.1:17655",
        "http://127.0.0.1:17654"
    ]
    private var pollTimer: Timer?
    private let session: URLSession
    private var lastBillingNotifiedAt: Date?
    private var statusClearTask: Task<Void, Never>?
    private var pushedReport: QuotaReport? = nil
    private var lastPushedAt: Date? = nil

    var onLayoutChanged: (() -> Void)?
    var onSummaryChanged: (() -> Void)?

    init() {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 8
        cfg.timeoutIntervalForResource = 65
        cfg.connectionProxyDictionary = [:] // Bypass proxy for loopback
        self.session = URLSession(configuration: cfg)

        let defaults = UserDefaults.standard
        if defaults.object(forKey: Self.kPinKey) != nil {
            self.isAlwaysOnTop = defaults.bool(forKey: Self.kPinKey)
        }
        if let savedPool = defaults.string(forKey: Self.kSelectedPoolKey), !savedPool.isEmpty {
            self.selectedPoolId = savedPool
        }
    }

    func setStatusNote(_ note: String?, autoClearSeconds: Double? = 5.0) {
        statusClearTask?.cancel()
        statusClearTask = nil
        statusNote = note
        if let note, !note.isEmpty, let delay = autoClearSeconds, delay > 0 {
            statusClearTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                guard !Task.isCancelled, self?.statusNote == note else { return }
                self?.statusNote = nil
            }
        }
    }

    func applyPushedReport(_ pushed: QuotaReport, tasks pushedTasks: PushedTasksPayload? = nil, advice pushedAdvice: PushedAdvicePayload? = nil) {
        self.pushedReport = pushed
        self.lastPushedAt = Date()
        self.report = pushed
        if let pushedTasks {
            self.tasks = pushedTasks
        }
        if let pushedAdvice {
            self.advice = pushedAdvice
        }
        self.sourceLabel = "扩展直推"
        if self.selectedPoolId.isEmpty, let first = pushed.pools?.first?.pool.id {
            self.selectedPoolId = first
        }
        setStatusNote("已接收 Chrome 扩展实时推送", autoClearSeconds: 4.0)
        maybeSendBillingNotification()
        onSummaryChanged?()
    }

    var freeImagePool: PoolReport? {
        pools.first(where: { $0.pool.id == "flow_free_images" })
    }

    var aiStudioPool: PoolReport? {
        pools.first(where: { $0.pool.syncSource == "quota_aistudio" })
    }

    var effectiveTopAdvice: (tag: String, title: String, detail: String, actionLabel: String, severity: String) {
        if let top = advice?.items?.first, let title = top.title, !title.isEmpty {
            return (
                top.tag ?? "今日建议",
                title,
                top.detail ?? "",
                top.actionLabel ?? "去调用",
                top.severity ?? "tip"
            )
        }
        if activeColabSessions > 0 {
            return ("立即止损", "Colab 有 \(activeColabSessions) 个会话计费中，不用请立即停表", "空转会持续扣除 CU，建议立即断开并删除运行时。", "一键停表", "danger")
        }
        if let fl = flowPool?.account.balance, fl > 0 {
            let resetStr = flowPool?.pool.meta?.resetAt ?? ""
            let title = resetStr.isEmpty
                ? "Flow 剩 \(QuotaFmt.num(fl)) 积分，建议优先消耗"
                : "Flow 剩 \(QuotaFmt.num(fl)) 积分（\(resetStr) 重置）"
            var parts: [String] = []
            if let img = freeImagePool, img.today.limit > 0 {
                parts.append("免费图今日余 \(QuotaFmt.num(img.today.signedRemaining))/\(QuotaFmt.num(img.today.limit)) 张（0积分）")
            }
            if let cu = colabPool?.account.balance, cu > 0 {
                parts.append("Colab L4 约可跑 \(Int(floor(cu / 2.0)))h")
            }
            let detail = parts.isEmpty
                ? "月底积分重置不结转，短镜和氛围视频建议优先走 Flow 队列。"
                : parts.joined(separator: " · ") + "。"
            return ("优先消耗", title, detail, "去调用", "tip")
        }
        if let cu = colabPool?.account.balance, cu > 0 {
            return ("GPU 选卡", "Colab 剩 \(QuotaFmt.num(cu)) CU（L4 约 \(Int(floor(cu / 2.0)))h）", "8 步 FastH3 出片优先选 L4 性价比最高，跑完记得停表。", "去调用", "tip")
        }
        return ("快速开始", "同步 4 项账号余量后生成算力调度建议", "点击右上角刷新按钮即可静默获取实时余额。", "去调用", "tip")
    }

    var runningTaskCount: Int {
        tasks?.summary?.running ?? 0
    }

    var queuedTaskCount: Int {
        tasks?.summary?.queued ?? 0
    }

    func startPolling() {
        Task { await refresh() }
        pollTimer?.invalidate()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 45, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                await self?.refresh()
            }
        }
    }

    var pools: [PoolReport] {
        var list = report?.pools ?? []
        if !list.contains(where: { $0.pool.id == "flow_free_images" }),
           let flow = list.first(where: { $0.pool.syncSource == "quota_flow" }) {
            let synth = PoolReport(
                pool: QuotaPool(
                    id: "flow_free_images",
                    name: "Flow 免费生图 · NB3",
                    unit: "张",
                    builtin: true,
                    syncSource: "",
                    account: flow.pool.account,
                    balance: nil,
                    dailyLimit: 900,
                    monthlyLimit: 27000,
                    lastSyncedAt: flow.pool.lastSyncedAt,
                    meta: PoolMeta(plan: nil, burnRatePerHour: nil, activeSessions: nil, resetAt: nil, usedGb: nil, totalGb: nil, tierCapUsd: nil, billingAccountId: nil, model: "Nano Banana 3", zeroCredit: true)
                ),
                today: PeriodStats(dateKey: report?.todayKey, monthKey: nil, used: 0, topup: 0, limit: 900, remaining: 900, signedRemaining: 900, percentUsed: 0, overBudget: false, daysRemaining: nil, avgDailyUsed: nil),
                month: PeriodStats(dateKey: nil, monthKey: report?.monthKey, used: 0, topup: 0, limit: 27000, remaining: 27000, signedRemaining: 27000, percentUsed: 0, overBudget: false, daysRemaining: nil, avgDailyUsed: nil),
                account: AccountSummary(balance: nil, avg7Daily: 0, estimatedDaysLeft: nil),
                dailyChart7: [],
                dailyRows: [],
                monthlyRows: [],
                recentEvents: []
            )
            list.append(synth)
        }
        return list
    }

    var accounts: [String] {
        report?.accounts ?? []
    }

    var visiblePools: [PoolReport] {
        guard !selectedAccountFilter.isEmpty else { return pools }
        return pools.filter { item in
            let acc = item.pool.account ?? ""
            return acc.isEmpty || acc == selectedAccountFilter
        }
    }

    var activePool: PoolReport? {
        visiblePools.first(where: { $0.pool.id == selectedPoolId }) ?? visiblePools.first ?? pools.first
    }

    var colabPool: PoolReport? {
        pools.first(where: { $0.pool.id == "colab_cu" || $0.pool.syncSource == "quota_colab" })
    }

    var flowPool: PoolReport? {
        pools.first(where: { $0.pool.id == "google_flow" || $0.pool.syncSource == "quota_flow" })
    }

    var activeColabSessions: Int {
        pools
            .filter { $0.pool.syncSource == "quota_colab" }
            .reduce(0) { $0 + Int(($1.pool.meta?.activeSessions ?? 0).rounded()) }
    }

    var activeSessionWarning: String {
        (report?.activeSessionWarning ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var overBudgetCount: Int {
        pools.filter { $0.today.overBudget || $0.month.overBudget }.count
    }

    var healthColor: Color {
        if activeColabSessions > 0 || !activeSessionWarning.isEmpty { return .red }
        if !isOnline && pools.isEmpty { return .red }
        if overBudgetCount > 0 { return .orange }
        return Color(red: 0.14, green: 0.65, blue: 0.36)
    }

    var shortSyncTime: String {
        guard let ts = report?.lastSyncAt, ts > 0 else { return "--:--" }
        let d = Date(timeIntervalSince1970: ts / 1000.0)
        let df = DateFormatter()
        df.dateFormat = "HH:mm"
        return df.string(from: d)
    }

    var autoSyncLabel: String {
        let mins = report?.effectiveAutoSyncMinutes ?? 0
        if mins >= 60 { return "每\(mins / 60)h" }
        if mins > 0 { return "每\(mins)m" }
        return "手动"
    }

    var accountGroups: [AccountGroup] {
        var order: [String] = []
        var map: [String: [PoolReport]] = [:]
        var titles: [String: String] = [:]

        let flowAccount = (flowPool?.pool.account ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        for item in visiblePools {
            var acc = (item.pool.account ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if acc.isEmpty && item.pool.id == "flow_free_images" && !flowAccount.isEmpty {
                acc = flowAccount
            }
            let gid: String
            let gtitle: String
            if !acc.isEmpty {
                gid = "acc:\(acc)"
                gtitle = acc
            } else if !(item.pool.syncSource ?? "").isEmpty {
                gid = "google_pending"
                gtitle = "Google 账号（待同步）"
            } else {
                gid = "custom"
                gtitle = "本地 / 自定义配额池"
            }
            if map[gid] == nil {
                order.append(gid)
                map[gid] = []
                titles[gid] = gtitle
            }
            map[gid]?.append(item)
        }
        return order.map { gid in
            AccountGroup(id: gid, title: titles[gid] ?? gid, items: map[gid] ?? [])
        }
    }

    func toggleExpanded() {
        isExpanded.toggle()
        onLayoutChanged?()
    }

    func setExpanded(_ expanded: Bool) {
        guard isExpanded != expanded else { return }
        isExpanded = expanded
        onLayoutChanged?()
    }

    func refresh() async {
        guard !isFetching else { return }
        isFetching = true
        defer {
            isFetching = false
            onSummaryChanged?()
        }

        for base in candidateBases {
            guard let url = URL(string: "\(base)/workbench/api/quota") else { continue }
            if let (data, resp) = try? await session.data(from: url),
               (resp as? HTTPURLResponse)?.statusCode == 200,
               let parsed = try? JSONDecoder().decode(QuotaApiResponse.self, from: data),
               let q = parsed.quota {
                self.activeApiBase = base
                self.isOnline = true
                // Keep a fresher live push from the standalone Chrome extension if newer than workbench state
                let pushedTs = pushedReport?.lastSyncAt ?? 0
                let wbTs = q.lastSyncAt ?? 0
                if let pushed = pushedReport, let lastPush = lastPushedAt,
                   Date().timeIntervalSince(lastPush) < 600, pushedTs > wbTs {
                    self.report = pushed
                    self.sourceLabel = "扩展直推"
                } else {
                    self.report = q
                    let port = base.hasSuffix("17654") ? "17654" : "17655"
                    self.sourceLabel = "本地 \(port)"
                }
                if self.selectedPoolId.isEmpty, let first = self.report?.pools?.first?.pool.id {
                    self.selectedPoolId = first
                }
                maybeSendBillingNotification()
                return
            }
        }

        // Standalone mode: prefer live pushed report in memory, else ~/.ultraquota/latest-report.json, else ~/.wodeappx cache
        self.activeApiBase = ""
        self.isOnline = false
        if let pushed = pushedReport {
            self.report = pushed
            self.sourceLabel = "扩展直推"
            return
        }
        if let (label, fallback) = loadDiskFallbackReport() {
            self.report = fallback
            self.sourceLabel = label
            if self.selectedPoolId.isEmpty, let first = fallback.pools?.first?.pool.id {
                self.selectedPoolId = first
            }
            return
        }

        self.sourceLabel = "待推送"
        setStatusNote("等待 UltraQuota Chrome 扩展推送（127.0.0.1:17890）或启动工作台", autoClearSeconds: nil)
    }

    private func loadDiskFallbackReport() -> (String, QuotaReport)? {
        // 1. Standalone Chrome extension direct push cache (~/.ultraquota/latest-report.json)
        if let data = FileManager.default.contents(atPath: LocalPushServer.cachePath) {
            if let parsed = try? JSONDecoder().decode(QuotaApiResponse.self, from: data),
               let q = parsed.quota,
               !(q.pools ?? []).isEmpty {
                if let t = parsed.tasks { self.tasks = t }
                if let a = parsed.advice { self.advice = a }
                return ("扩展缓存", q)
            }
            if let direct = try? JSONDecoder().decode(QuotaReport.self, from: data),
               !(direct.pools ?? []).isEmpty {
                return ("扩展缓存", direct)
            }
        }

        // 2. WodeAppX workbench disk cache (~/.wodeappx/workbench-state.json)
        let path = (NSHomeDirectory() as NSString).appendingPathComponent(".wodeappx/workbench-state.json")
        guard let data = FileManager.default.contents(atPath: path),
              let disk = try? JSONDecoder().decode(DiskWorkbenchState.self, from: data),
              let q = disk.quota,
              let rawPools = q.pools, !rawPools.isEmpty else {
            return nil
        }
        let accs = Array(Set(rawPools.compactMap { $0.account }.filter { !$0.isEmpty })).sorted()
        let wrapped = rawPools.map { p in
            PoolReport(
                pool: p,
                today: PeriodStats(dateKey: nil, monthKey: nil, used: 0, topup: 0, limit: p.dailyLimit ?? 0, remaining: p.dailyLimit, signedRemaining: p.dailyLimit, percentUsed: 0, overBudget: false, daysRemaining: nil, avgDailyUsed: nil),
                month: PeriodStats(dateKey: nil, monthKey: nil, used: 0, topup: 0, limit: p.monthlyLimit ?? 0, remaining: p.monthlyLimit, signedRemaining: p.monthlyLimit, percentUsed: 0, overBudget: false, daysRemaining: nil, avgDailyUsed: nil),
                account: AccountSummary(balance: p.balance, avg7Daily: 0, estimatedDaysLeft: nil),
                dailyChart7: [],
                dailyRows: [],
                monthlyRows: [],
                recentEvents: []
            )
        }
        return (
            "离线缓存",
            QuotaReport(
                todayKey: nil,
                monthKey: nil,
                accounts: accs,
                autoSyncIntervalMinutes: q.autoSyncIntervalMinutes,
                settings: nil,
                lastSyncAt: q.lastSyncAt,
                activeSessionWarning: q.activeSessionWarning,
                pools: wrapped
            )
        )
    }

    private func resolveApiBase() async -> String? {
        if !activeApiBase.isEmpty { return activeApiBase }
        await refresh()
        return activeApiBase.isEmpty ? nil : activeApiBase
    }

    func syncNow(sources: [String]? = nil) async {
        guard !isSyncing else { return }
        isSyncing = true
        setStatusNote(sources == nil ? "正在静默查询 4 项账号余量…" : "正在查询单项余量…", autoClearSeconds: nil)
        defer {
            isSyncing = false
            onSummaryChanged?()
        }

        guard let base = await resolveApiBase(),
              let url = URL(string: "\(base)/workbench/api/quota/sync") else {
            setStatusNote("独立直推模式：点击 Chrome 扩展同步即可实时刷新", autoClearSeconds: 6.0)
            return
        }

        let knownBillingId = self.aiStudioPool?.pool.meta?.billingAccountId ?? ""
        let wantsGcp = (sources == nil || sources!.isEmpty || sources!.contains("quota_aistudio"))
        // If billingAccountId is already known, read live GCP Credits directly to avoid stale $100 static bounce on 17655.
        let serverSources: [String]?
        if wantsGcp && !knownBillingId.isEmpty {
            let baseList = (sources == nil || sources!.isEmpty)
                ? ["quota_colab", "quota_flow", "quota_drive"]
                : sources!.filter { $0 != "quota_aistudio" }
            serverSources = baseList
        } else {
            serverSources = sources
        }

        var okCount = 0
        var totalCount = 0
        var failedNames: [String] = []

        if serverSources == nil || !(serverSources?.isEmpty ?? true) {
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            var bodyObj: [String: Any] = [:]
            if let serverSources, !serverSources.isEmpty {
                bodyObj["sources"] = serverSources
            }
            req.httpBody = try? JSONSerialization.data(withJSONObject: bodyObj)
            req.timeoutInterval = 60

            do {
                let (data, resp) = try await session.data(for: req)
                guard (resp as? HTTPURLResponse)?.statusCode == 200,
                      let parsed = try? JSONDecoder().decode(QuotaApiResponse.self, from: data) else {
                    setStatusNote("同步失败，请确认 Chrome 已打开且扩展已连接", autoClearSeconds: 6.0)
                    return
                }
                if let q = parsed.quota {
                    self.report = q
                    self.isOnline = true
                    let port = base.hasSuffix("17654") ? "17654" : "17655"
                    self.sourceLabel = "本地 \(port)"
                }
                let items = parsed.results ?? []
                okCount += items.filter { $0.ok }.count
                totalCount += items.count
                failedNames += items.filter { !$0.ok }.map { QuotaFmt.sourceShort($0.sourceId) }
            } catch {
                setStatusNote("查询出错：\(error.localizedDescription)", autoClearSeconds: 7.0)
                return
            }
        }

        if wantsGcp, let bid = self.aiStudioPool?.pool.meta?.billingAccountId, !bid.isEmpty {
            let gcpOk = await syncLiveGcpCreditsViaLocalBridge(billingAccountId: bid, apiBase: base)
            if !knownBillingId.isEmpty {
                totalCount += 1
                if gcpOk { okCount += 1 } else { failedNames.append("Vertex 赠金") }
            }
        }

        if totalCount == 0 {
            setStatusNote("同步完成", autoClearSeconds: 5.0)
        } else if okCount == totalCount {
            setStatusNote("已同步 \(okCount)/\(totalCount) 项实时余量", autoClearSeconds: 5.0)
        } else {
            let failed = failedNames.joined(separator: "、")
            setStatusNote("同步 \(okCount)/\(totalCount) · 未读到：\(failed)", autoClearSeconds: 7.0)
        }
        maybeSendBillingNotification()
    }

    @discardableResult
    private func syncLiveGcpCreditsViaLocalBridge(billingAccountId: String, apiBase: String) async -> Bool {
        guard let bridgeUrl = URL(string: "http://127.0.0.1:17654/agent/call") else { return false }

        func bridgeCall(_ action: String, args: [String: Any], timeout: TimeInterval = 14) async -> [String: Any]? {
            var req = URLRequest(url: bridgeUrl)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.timeoutInterval = timeout
            req.httpBody = try? JSONSerialization.data(withJSONObject: ["action": action, "args": args])
            guard let (data, resp) = try? await session.data(for: req),
                  (resp as? HTTPURLResponse)?.statusCode == 200,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  (obj["ok"] as? Bool) == true else {
                return nil
            }
            return obj["result"] as? [String: Any]
        }

        let targetUrl = "https://console.cloud.google.com/billing/\(billingAccountId)/credits/all"
        guard let opened = await bridgeCall("open_url", args: ["url": targetUrl, "newTab": true]),
              let tab = opened["tab"] as? [String: Any],
              let tabId = tab["id"] as? Int else {
            return false
        }
        defer {
            Task {
                _ = await bridgeCall("execute", args: [
                    "action": "page.cdp",
                    "args": ["tabId": tabId, "method": "Page.close", "params": [String: Any]()]
                ], timeout: 8)
            }
        }

        let regex = try? NSRegularExpression(
            pattern: "(?:Available|有效|可用)\\s+\\d+(?:\\.\\d+)?%\\s+\\$([\\d,]+(?:\\.\\d{1,2})?)\\s+\\$([\\d,]+(?:\\.\\d{1,2})?)",
            options: [.caseInsensitive]
        )
        var remainingSum: Double = 0
        var originalSum: Double = 0
        var matchedRows = 0

        for _ in 0..<8 {
            try? await Task.sleep(nanoseconds: 1_400_000_000)
            guard let read = await bridgeCall("read_page", args: ["tabId": tabId], timeout: 12),
                  let page = read["page"] as? [String: Any],
                  let text = page["text"] as? String, !text.isEmpty else {
                continue
            }
            if let regex {
                let ns = text as NSString
                let matches = regex.matches(in: text, range: NSRange(location: 0, length: ns.length))
                if !matches.isEmpty {
                    remainingSum = 0
                    originalSum = 0
                    matchedRows = 0
                    for m in matches where m.numberOfRanges >= 3 {
                        let remStr = ns.substring(with: m.range(at: 1)).replacingOccurrences(of: ",", with: "")
                        let origStr = ns.substring(with: m.range(at: 2)).replacingOccurrences(of: ",", with: "")
                        if let rem = Double(remStr), let orig = Double(origStr) {
                            remainingSum += rem
                            originalSum += orig
                            matchedRows += 1
                        }
                    }
                    if matchedRows > 0 { break }
                }
            }
            if text.localizedCaseInsensitiveContains("No credits") || text.contains("暂无赠金") {
                matchedRows = -1
                break
            }
        }

        guard matchedRows != 0 else { return false }
        let liveBalance = matchedRows > 0 ? (remainingSum * 100).rounded() / 100 : 0.0
        let origRounded = matchedRows > 0 ? (originalSum * 100).rounded() / 100 : 0.0
        if let prevBal = self.aiStudioPool?.account.balance, abs(prevBal - liveBalance) < 0.005 {
            return true
        }
        guard let recUrl = URL(string: "\(apiBase)/workbench/api/quota/record") else { return false }
        var recReq = URLRequest(url: recUrl)
        recReq.httpMethod = "POST"
        recReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
        recReq.timeoutInterval = 12
        let note = origRounded > 0
            ? "GCP Billing 实时赠金对账（Vertex / AI Studio）：剩余 $\(QuotaFmt.num(liveBalance)) / 原额 $\(QuotaFmt.num(origRounded))"
            : "GCP Billing 实时赠金对账：$\(QuotaFmt.num(liveBalance))"
        let payload: [String: Any] = [
            "poolId": "aistudio_billing",
            "kind": "calibrate",
            "actualBalance": liveBalance,
            "recordDiffAsUsage": true,
            "note": note,
        ]
        recReq.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        if let (data, resp) = try? await session.data(for: recReq),
           (resp as? HTTPURLResponse)?.statusCode == 200,
           let parsed = try? JSONDecoder().decode(QuotaApiResponse.self, from: data),
           let q = parsed.quota {
            self.report = q
            return true
        }
        return false
    }

    func startColabNow() async {
        guard !isStartingColab else { return }
        isStartingColab = true
        setStatusNote("正在启动 Colab 并抓取 ComfyUI 隧道…", autoClearSeconds: nil)
        defer {
            isStartingColab = false
            onSummaryChanged?()
        }
        guard let base = await resolveApiBase(),
              let url = URL(string: "\(base)/workbench/api/colab/action") else {
            setStatusNote("独立模式：已为你打开 Colab 页面，可在 Chrome 扩展一键抓隧道", autoClearSeconds: 6.0)
            openSourcePage("quota_colab")
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data("{\"action\":\"start\"}".utf8)
        req.timeoutInterval = 300
        if let (_, resp) = try? await session.data(for: req),
           (resp as? HTTPURLResponse)?.statusCode == 200 {
            setStatusNote("Colab 已启动，正在刷新余量状态…", autoClearSeconds: 5.0)
            await refresh()
        } else {
            setStatusNote("自动开机未完成，已可切回 Colab 页面查看", autoClearSeconds: 6.0)
        }
    }

    func stopColabNow() async {
        guard !isStoppingColab else { return }
        isStoppingColab = true
        setStatusNote("正在断开 Colab 运行时停表…", autoClearSeconds: nil)
        defer {
            isStoppingColab = false
            onSummaryChanged?()
        }
        guard let base = await resolveApiBase(),
              let url = URL(string: "\(base)/workbench/api/colab/action") else {
            setStatusNote("请点击 Colab 卡片右上角打开页面手动关机", autoClearSeconds: 6.0)
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data("{\"action\":\"stop\"}".utf8)
        req.timeoutInterval = 35
        if let (_, resp) = try? await session.data(for: req),
           (resp as? HTTPURLResponse)?.statusCode == 200 {
            setStatusNote("已发送 Colab 关机指令，正在复核会话…", autoClearSeconds: nil)
            await syncNow(sources: ["quota_colab"])
        } else {
            setStatusNote("自动关机未完成，建议打开 Colab 页面确认", autoClearSeconds: 6.0)
        }
    }

    func setAutoSync(minutes: Int) async {
        guard let base = await resolveApiBase(),
              let url = URL(string: "\(base)/workbench/api/quota/auto-sync") else {
            setStatusNote("独立模式下请在 Chrome 扩展设置定时同步", autoClearSeconds: 5.0)
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["intervalMinutes": minutes])
        if let (data, resp) = try? await session.data(for: req),
           (resp as? HTTPURLResponse)?.statusCode == 200,
           let parsed = try? JSONDecoder().decode(QuotaApiResponse.self, from: data),
           let q = parsed.quota {
            self.report = q
            setStatusNote(minutes > 0 ? "已开启后台定时同步（每 \(minutes) 分钟）" : "已切换为手动同步", autoClearSeconds: 5.0)
            onSummaryChanged?()
        }
    }

    func submitQuickRecord() async {
        guard let val = Double(recordAmountText.trimmingCharacters(in: .whitespacesAndNewlines)), val.isFinite else {
            setStatusNote("请输入有效数值", autoClearSeconds: 4.0)
            return
        }
        guard let base = await resolveApiBase(),
              let url = URL(string: "\(base)/workbench/api/quota/record") else {
            setStatusNote("独立模式下请在 Chrome 扩展看板中记账", autoClearSeconds: 5.0)
            return
        }
        var body: [String: Any] = [
            "poolId": selectedPoolId,
            "kind": recordKind,
            "note": recordNoteText.trimmingCharacters(in: .whitespacesAndNewlines)
        ]
        if recordKind == "calibrate" {
            body["actualBalance"] = val
            body["recordDiffAsUsage"] = true
        } else {
            body["amount"] = val
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        if let (data, resp) = try? await session.data(for: req),
           (resp as? HTTPURLResponse)?.statusCode == 200,
           let parsed = try? JSONDecoder().decode(QuotaApiResponse.self, from: data),
           let q = parsed.quota {
            self.report = q
            self.recordAmountText = ""
            self.recordNoteText = ""
            setStatusNote("已更新余量与每日/每月统计", autoClearSeconds: 5.0)
            onSummaryChanged?()
        } else {
            setStatusNote("记账提交失败", autoClearSeconds: 5.0)
        }
    }

    func createCustomPool() async {
        let name = newPoolName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else {
            setStatusNote("请填写配额池名称", autoClearSeconds: 4.0)
            return
        }
        guard let base = await resolveApiBase(),
              let url = URL(string: "\(base)/workbench/api/quota/pool") else {
            setStatusNote("独立模式下请在 Chrome 扩展看板中添加配额池", autoClearSeconds: 5.0)
            return
        }
        var body: [String: Any] = [
            "name": name,
            "unit": newPoolUnit.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "次" : newPoolUnit.trimmingCharacters(in: .whitespacesAndNewlines),
            "dailyLimit": Double(newPoolDaily) ?? 0,
            "monthlyLimit": Double(newPoolMonthly) ?? 0
        ]
        if let bal = Double(newPoolBalance.trimmingCharacters(in: .whitespacesAndNewlines)) {
            body["balance"] = bal
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        if let (data, resp) = try? await session.data(for: req),
           (resp as? HTTPURLResponse)?.statusCode == 200,
           let parsed = try? JSONDecoder().decode(QuotaApiResponse.self, from: data),
           let q = parsed.quota {
            self.report = q
            if let newest = q.pools?.last?.pool.id {
                self.selectedPoolId = newest
            }
            self.newPoolName = ""
            self.newPoolBalance = ""
            setStatusNote("已创建配额池：\(name)", autoClearSeconds: 5.0)
            onSummaryChanged?()
        } else {
            setStatusNote("创建配额池失败", autoClearSeconds: 5.0)
        }
    }

    func deleteCustomPool(_ poolId: String) async {
        guard let base = await resolveApiBase(),
              let url = URL(string: "\(base)/workbench/api/quota/pool/delete") else {
            setStatusNote("独立模式下请在 Chrome 扩展看板中删除配额池", autoClearSeconds: 5.0)
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["id": poolId])
        if let (data, resp) = try? await session.data(for: req),
           (resp as? HTTPURLResponse)?.statusCode == 200,
           let parsed = try? JSONDecoder().decode(QuotaApiResponse.self, from: data),
           let q = parsed.quota {
            self.report = q
            if self.selectedPoolId == poolId {
                self.selectedPoolId = q.pools?.first?.pool.id ?? "colab_cu"
            }
            setStatusNote("已删除自定义配额池", autoClearSeconds: 4.0)
            onSummaryChanged?()
        } else {
            setStatusNote("删除配额池失败", autoClearSeconds: 5.0)
        }
    }

    func deleteEvent(_ eventId: String) async {
        guard let base = await resolveApiBase(),
              let url = URL(string: "\(base)/workbench/api/quota/event/delete") else {
            setStatusNote("独立模式下请在 Chrome 扩展看板中删除流水", autoClearSeconds: 5.0)
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["eventId": eventId, "revertBalance": true])
        if let (data, resp) = try? await session.data(for: req),
           (resp as? HTTPURLResponse)?.statusCode == 200,
           let parsed = try? JSONDecoder().decode(QuotaApiResponse.self, from: data),
           let q = parsed.quota {
            self.report = q
            setStatusNote("已删除该流水并回退余量", autoClearSeconds: 4.0)
            onSummaryChanged?()
        } else {
            setStatusNote("删除流水失败", autoClearSeconds: 5.0)
        }
    }

    private func maybeSendBillingNotification() {
        guard !activeSessionWarning.isEmpty else { return }
        if let last = lastBillingNotifiedAt, Date().timeIntervalSince(last) < 900 { return }
        lastBillingNotifiedAt = Date()
        let escaped = activeSessionWarning.replacingOccurrences(of: "\"", with: "'")
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        proc.arguments = ["-e", "display notification \"\(escaped)\" with title \"算力余量 · Colab 计费提醒\""]
        try? proc.run()
    }

    func openWebWorkbench() {
        let base = activeApiBase.isEmpty ? "http://127.0.0.1:17655" : activeApiBase
        if let url = URL(string: "\(base)/workbench") {
            NSWorkspace.shared.open(url)
        }
    }

    func openSourcePage(_ sourceId: String?) {
        let urlStr: String
        switch sourceId {
        case "quota_colab": urlStr = "https://colab.research.google.com/"
        case "quota_flow": urlStr = "https://flow.google.com/"
        case "quota_drive": urlStr = "https://drive.google.com/drive/my-drive"
        case "quota_aistudio":
            if let bid = aiStudioPool?.pool.meta?.billingAccountId, !bid.isEmpty {
                urlStr = "https://console.cloud.google.com/billing/\(bid)/credits/all"
            } else {
                urlStr = "https://aistudio.google.com/billing"
            }
        default:
            openWebWorkbench()
            return
        }
        if let url = URL(string: urlStr) {
            NSWorkspace.shared.open(url)
        }
    }
}

// MARK: - Formatting Helpers

enum QuotaFmt {
    static let cobalt = Color(red: 0.114, green: 0.373, blue: 0.749) // #1d5fbf

    static func sourceShort(_ src: String) -> String {
        switch src {
        case "quota_colab": return "Colab"
        case "quota_flow": return "Flow"
        case "quota_drive": return "Drive"
        case "quota_aistudio": return "Vertex 赠金"
        default: return src
        }
    }

    static func displayName(_ item: PoolReport) -> String {
        if item.pool.syncSource == "quota_aistudio" && item.pool.name == "AI Studio 赠金" {
            return "Vertex / AI Studio 赠金"
        }
        if item.pool.id == "flow_free_images" && item.pool.name == "Flow 每日免费生图" {
            return "Flow 免费生图 · NB3"
        }
        return item.pool.name
    }

    static func accentColor(for item: PoolReport) -> Color {
        if item.pool.syncSource == "quota_colab", (item.pool.meta?.activeSessions ?? 0) > 0 {
            return .red
        }
        if item.today.overBudget || item.month.overBudget {
            return .orange
        }
        if item.pool.id == "flow_free_images" {
            return Color(red: 0.14, green: 0.62, blue: 0.42)
        }
        switch item.pool.syncSource {
        case "quota_colab": return cobalt
        case "quota_flow": return Color(red: 0.16, green: 0.52, blue: 0.44)
        case "quota_drive": return Color(red: 0.24, green: 0.47, blue: 0.78)
        case "quota_aistudio": return Color(red: 0.32, green: 0.36, blue: 0.44)
        default: return Color.secondary
        }
    }

    static func num(_ v: Double?) -> String {
        guard let v, v.isFinite else { return "-" }
        let nf = NumberFormatter()
        nf.numberStyle = .decimal
        nf.maximumFractionDigits = abs(v.rounded() - v) < 0.005 ? 0 : 2
        return nf.string(from: NSNumber(value: v)) ?? String(format: "%.2f", v)
    }

    static func compact(_ v: Double?) -> String {
        guard let v, v.isFinite else { return "-" }
        if v >= 10000 { return String(format: "%.1fk", v / 1000.0) }
        return num(v)
    }

    static func balanceDisplay(_ item: PoolReport) -> String {
        if let bal = item.account.balance {
            if item.pool.unit == "USD" {
                return "$\(num(bal))"
            }
            return "\(num(bal)) \(item.pool.unit)"
        }
        if (item.pool.syncSource ?? "").isEmpty {
            if item.today.limit > 0 {
                return "\(num(item.today.signedRemaining))/\(num(item.today.limit)) \(item.pool.unit)"
            }
            return "\(num(item.today.used)) \(item.pool.unit)"
        }
        return "待同步"
    }

    static func subline(_ item: PoolReport) -> String {
        let meta = item.pool.meta
        switch item.pool.syncSource {
        case "quota_colab":
            let plan = meta?.plan ?? "Colab"
            let sess = Int((meta?.activeSessions ?? 0).rounded())
            let rate = meta?.burnRatePerHour ?? 0
            return sess > 0
                ? "\(plan) · \(sess) 会话计费中（\(num(rate)) CU/h）"
                : "\(plan) · 0 会话 · 今日已用 \(num(item.today.used)) CU"
        case "quota_flow":
            if let r = meta?.resetAt, !r.isEmpty {
                return "重置 \(r) · 本月已用 \(num(item.month.used))"
            }
            return "今日已用 \(num(item.today.used)) 积分"
        case "quota_drive":
            if let used = meta?.usedGb, let total = meta?.totalGb {
                let totalStr = total >= 1024 ? "\(num(total / 1024)) TB" : "\(num(total)) GB"
                return "已用 \(num(used)) GB / \(totalStr)"
            }
            return "Google Drive 存储"
        case "quota_aistudio":
            var parts: [String] = ["Vertex + AI Studio"]
            if let orig = meta?.originalCreditsUsd {
                parts.append("原额 $\(num(orig))")
            } else if let cap = meta?.tierCapUsd {
                parts.append("层级上限 $\(num(cap))")
            }
            if item.today.used > 0.001 {
                parts.append("今日已用 $\(num(item.today.used))")
            } else if let end = meta?.creditEndDate, !end.isEmpty {
                parts.append("至 \(end)")
            } else if let bid = meta?.billingAccountId, !bid.isEmpty {
                parts.append("ID \(bid)")
            }
            return parts.joined(separator: " · ")
        default:
            if item.pool.id == "flow_free_images" {
                let rawModel = meta?.model ?? "Nano Banana 3"
                let model = rawModel == "Nano Banana 2.1" ? "Nano Banana 3" : rawModel
                return "0 积分 · \(model) (1K 600+2K 300) · 今日已用 \(num(item.today.used)) \(item.pool.unit)"
            }
            return item.today.limit > 0
                ? "今日余 \(num(item.today.signedRemaining)) / \(num(item.today.limit)) \(item.pool.unit)"
                : "今日已用 \(num(item.today.used)) \(item.pool.unit)"
        }
    }

    static func shortEventTime(_ ts: Double?) -> String {
        guard let ts, ts > 0 else { return "" }
        let d = Date(timeIntervalSince1970: ts / 1000.0)
        let df = DateFormatter()
        df.dateFormat = "MM-dd HH:mm"
        return df.string(from: d)
    }
}

// MARK: - Frosted Backdrop

struct VisualEffectBackdrop: NSViewRepresentable {
    var material: NSVisualEffectView.Material = .popover
    var blendingMode: NSVisualEffectView.BlendingMode = .behindWindow

    func makeNSView(context: Context) -> NSVisualEffectView {
        let v = NSVisualEffectView()
        v.material = material
        v.blendingMode = blendingMode
        v.state = .active
        v.isEmphasized = true
        return v
    }

    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {
        nsView.material = material
        nsView.blendingMode = blendingMode
    }
}

// MARK: - Root, Collapsed Capsule & Expanded Panel

struct QuotaHUDRootView: View {
    @ObservedObject var store: QuotaStore
    var onSnapTopRight: () -> Void
    var onHideToMenuBar: () -> Void
    var onTogglePin: () -> Void

    var body: some View {
        Group {
            if store.isExpanded {
                ExpandedQuotaHUDView(
                    store: store,
                    onSnapTopRight: onSnapTopRight,
                    onHideToMenuBar: onHideToMenuBar,
                    onTogglePin: onTogglePin
                )
            } else {
                CollapsedQuotaPillView(store: store)
            }
        }
        .background(VisualEffectBackdrop(material: .popover, blendingMode: .behindWindow))
        .clipShape(RoundedRectangle(cornerRadius: store.isExpanded ? 14 : 19, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: store.isExpanded ? 14 : 19, style: .continuous)
                .strokeBorder(Color.primary.opacity(0.14), lineWidth: 1)
        )
        .focusEffectDisabled()
    }
}

struct CollapsedQuotaPillView: View {
    @ObservedObject var store: QuotaStore

    private var summaryText: String {
        let cu = store.colabPool?.account.balance
        let fl = store.flowPool?.account.balance
        if let cu, let fl {
            return "\(QuotaFmt.num(cu.rounded())) CU · \(QuotaFmt.compact(fl))"
        }
        if let cu {
            return "\(QuotaFmt.num(cu)) CU"
        }
        return store.isOnline ? "点击同步" : "待推送"
    }

    var body: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(store.healthColor)
                .frame(width: 8, height: 8)

            Text("余量")
                .font(.system(size: 12.5, weight: .semibold))

            if store.activeColabSessions > 0 {
                Text("计费\(store.activeColabSessions)")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1.5)
                    .background(Capsule().fill(Color.red))
            } else if store.runningTaskCount > 0 || store.queuedTaskCount > 0 {
                let badge = store.runningTaskCount > 0
                    ? (store.queuedTaskCount > 0 ? "跑\(store.runningTaskCount)·待\(store.queuedTaskCount)" : "跑\(store.runningTaskCount)")
                    : "待\(store.queuedTaskCount)"
                Text(badge)
                    .font(.system(size: 11, weight: .semibold).monospacedDigit())
                    .foregroundColor(.white)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1.5)
                    .background(Capsule().fill(QuotaFmt.cobalt))
            } else if store.overBudgetCount > 0 {
                Text("超额\(store.overBudgetCount)")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1.5)
                    .background(Capsule().fill(Color.orange))
            } else {
                Text(summaryText)
                    .font(.system(size: 11.5, weight: .medium).monospacedDigit())
                    .foregroundColor(.secondary)
                    .lineLimit(1)
            }

            Spacer(minLength: 2)

            if store.isSyncing || store.isFetching {
                ProgressView()
                    .controlSize(.mini)
                    .scaleEffect(0.75)
            } else {
                Text(store.shortSyncTime)
                    .font(.system(size: 11).monospacedDigit())
                    .foregroundColor(.secondary)
            }

            Button(action: { store.toggleExpanded() }) {
                Image(systemName: "chevron.down")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(.secondary)
                    .frame(width: 22, height: 22)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .focusEffectDisabled()
            .help("展开算力余量面板")
        }
        .padding(.horizontal, 12)
        .frame(width: 262, height: 38)
        .contentShape(Rectangle())
        .onTapGesture {
            store.toggleExpanded()
        }
    }
}

struct ExpandedQuotaHUDView: View {
    @ObservedObject var store: QuotaStore
    var onSnapTopRight: () -> Void
    var onHideToMenuBar: () -> Void
    var onTogglePin: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            // Header
            HStack(spacing: 8) {
                Circle()
                    .fill(store.healthColor)
                    .frame(width: 8, height: 8)

                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text("算力余量")
                            .font(.system(size: 13.5, weight: .semibold))
                        if let firstAcc = store.accounts.first {
                            Text(store.accounts.count > 1 ? "\(firstAcc.split(separator: "@").first ?? "") 等\(store.accounts.count)" : firstAcc)
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundColor(.secondary)
                                .lineLimit(1)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1)
                                .background(Capsule().fill(Color.primary.opacity(0.07)))
                        }
                    }
                    Text("同步 \(store.shortSyncTime) · \(store.pools.count) 池 · 定时 \(store.autoSyncLabel)")
                        .font(.system(size: 10.5).monospacedDigit())
                        .foregroundColor(.secondary)
                }

                Spacer()

                Button(action: { Task { await store.syncNow(sources: nil) } }) {
                    Group {
                        if store.isSyncing {
                            ProgressView().controlSize(.mini).scaleEffect(0.8)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(.system(size: 12, weight: .medium))
                        }
                    }
                    .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
                .disabled(store.isSyncing)
                .help("立即按账号静默同步 4 项余量")

                Button(action: { store.openWebWorkbench() }) {
                    Image(systemName: "arrow.up.right.square")
                        .font(.system(size: 12, weight: .medium))
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
                .help("在浏览器打开完整余量工作台")

                Button(action: { store.toggleExpanded() }) {
                    Image(systemName: "minus")
                        .font(.system(size: 12, weight: .semibold))
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
                .help("折叠回右上角胶囊 (Esc)")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)

            // Active Colab billing alert
            if !store.activeSessionWarning.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 12))
                        .foregroundColor(.red)
                    Text(store.activeSessionWarning)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(.red)
                        .lineLimit(2)
                    Spacer(minLength: 4)
                    Button(action: { Task { await store.stopColabNow() } }) {
                        Text(store.isStoppingColab ? "关机中" : "一键关机")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(RoundedRectangle(cornerRadius: 5).fill(Color.red))
                    }
                    .buttonStyle(.plain)
                    .disabled(store.isStoppingColab)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(Color.red.opacity(0.11))
            }

            Divider().opacity(0.5)

            // Tabs
            HStack(spacing: 6) {
                ForEach(QuotaHUDTab.allCases, id: \.self) { tab in
                    let isSel = store.selectedTab == tab
                    Button(action: { store.selectedTab = tab }) {
                        Text(tab.rawValue)
                            .font(.system(size: 12, weight: isSel ? .semibold : .regular))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: 7, style: .continuous)
                                    .fill(isSel ? Color.primary.opacity(0.11) : Color.clear)
                            )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)

            if let note = store.statusNote, !note.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "info.circle")
                        .font(.system(size: 11))
                    Text(note)
                        .font(.system(size: 11))
                        .lineLimit(1)
                    Spacer()
                }
                .foregroundColor(.secondary)
                .padding(.horizontal, 12)
                .padding(.bottom, 5)
            }

            Divider().opacity(0.45)

            // Scroll Body
            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 10) {
                    switch store.selectedTab {
                    case .overview:
                        QuotaOverviewTab(store: store)
                    case .call:
                        QuotaCallTab(store: store)
                    case .ledger:
                        QuotaLedgerTab(store: store)
                    case .actions:
                        QuotaActionsTab(store: store)
                    }
                }
                .padding(10)
            }

            Divider().opacity(0.5)

            // Footer
            HStack(spacing: 10) {
                Text(store.isOnline ? "\(store.sourceLabel) · 45s刷新" : "\(store.sourceLabel) · 17890监听")
                    .font(.system(size: 10.5))
                    .foregroundColor(.secondary)

                Spacer()

                Button(action: onTogglePin) {
                    HStack(spacing: 3) {
                        Image(systemName: store.isAlwaysOnTop ? "pin.fill" : "pin.slash")
                            .font(.system(size: 10))
                        Text(store.isAlwaysOnTop ? "已置顶" : "未置顶")
                            .font(.system(size: 10.5))
                    }
                    .foregroundColor(store.isAlwaysOnTop ? QuotaFmt.cobalt : .secondary)
                }
                .buttonStyle(.plain)

                Button(action: onSnapTopRight) {
                    Text("归位")
                        .font(.system(size: 10.5))
                        .foregroundColor(.secondary)
                }
                .buttonStyle(.plain)
                .help("回到屏幕右上角")

                Button(action: onHideToMenuBar) {
                    Text("藏入状态栏")
                        .font(.system(size: 10.5))
                        .foregroundColor(.secondary)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
        }
        .frame(width: 408, height: 576)
    }
}

// MARK: - Tab 1: Overview

struct QuotaOverviewTab: View {
    @ObservedObject var store: QuotaStore

    var body: some View {
        // Actionable Today Advice Card
        let tip = store.effectiveTopAdvice
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text(tip.tag)
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(tip.severity == "danger" ? .white : QuotaFmt.cobalt)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1.5)
                    .background(
                        Capsule().fill(tip.severity == "danger" ? Color.red : QuotaFmt.cobalt.opacity(0.14))
                    )
                Text("今日算力建议")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundColor(.secondary)
                Spacer()
                Button(action: {
                    if tip.severity == "danger" {
                        Task { await store.stopColabNow() }
                    } else {
                        store.selectedTab = .call
                    }
                }) {
                    Text(tip.actionLabel)
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundColor(tip.severity == "danger" ? .red : QuotaFmt.cobalt)
                }
                .buttonStyle(.plain)
            }
            Text(tip.title)
                .font(.system(size: 11.5, weight: .semibold).monospacedDigit())
                .lineLimit(2)
            if !tip.detail.isEmpty {
                Text(tip.detail)
                    .font(.system(size: 10.5))
                    .foregroundColor(.secondary)
                    .lineLimit(2)
            }
        }
        .padding(8)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(tip.severity == "danger" ? Color.red.opacity(0.1) : QuotaFmt.cobalt.opacity(0.06))
        )

        if let tasks = store.tasks,
           let jobs = tasks.jobs,
           (!jobs.isEmpty || (tasks.colab?.isConnected ?? false)) {
            let runN = tasks.summary?.running ?? 0
            let qN = tasks.summary?.queued ?? 0
            let todayN = tasks.summary?.todayCompleted ?? 0
            let latest = jobs.first
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Image(systemName: runN > 0 ? "play.circle.fill" : "checklist")
                        .font(.system(size: 11))
                        .foregroundColor(runN > 0 ? QuotaFmt.cobalt : .secondary)
                    Text("扩展调用队列")
                        .font(.system(size: 11.5, weight: .semibold))
                    Spacer()
                    Text(runN > 0 || qN > 0 ? "运行 \(runN) · 排队 \(qN)" : "今日完成 \(todayN) 条")
                        .font(.system(size: 10.5).monospacedDigit())
                        .foregroundColor(runN > 0 ? QuotaFmt.cobalt : .secondary)
                }
                if let latest {
                    HStack(spacing: 6) {
                        Text(latest.runner == "google_flow" ? "Flow" : "FastH3")
                            .font(.system(size: 9.5, weight: .semibold))
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(RoundedRectangle(cornerRadius: 4).fill(Color.primary.opacity(0.08)))
                        Text(latest.label ?? latest.statusText ?? "")
                            .font(.system(size: 10.5))
                            .foregroundColor(.secondary)
                            .lineLimit(1)
                        Spacer()
                        if let usage = latest.usageRecorded, let amt = usage.amount, amt > 0 {
                            Text("-\(QuotaFmt.num(amt)) \(usage.unit ?? "")")
                                .font(.system(size: 10, weight: .semibold).monospacedDigit())
                                .foregroundColor(QuotaFmt.cobalt)
                        }
                    }
                }
            }
            .padding(8)
            .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(QuotaFmt.cobalt.opacity(runN > 0 ? 0.1 : 0.05))
            )
        }

        if store.accounts.count > 1 {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    accountChip(title: "全部 (\(store.accounts.count))", value: "")
                    ForEach(store.accounts, id: \.self) { acc in
                        accountChip(title: String(acc.split(separator: "@").first ?? Substring(acc)), value: acc)
                    }
                }
            }
        }

        if store.accountGroups.isEmpty {
            VStack(spacing: 8) {
                Text("暂无配额数据")
                    .font(.system(size: 12.5))
                    .foregroundColor(.secondary)
                Button("立即按账号同步") { Task { await store.syncNow() } }
                    .controlSize(.small)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 36)
        } else {
            ForEach(store.accountGroups) { grp in
                let isCollapsed = store.collapsedAccountIds.contains(grp.id)
                VStack(alignment: .leading, spacing: 6) {
                    Button(action: {
                        if isCollapsed { store.collapsedAccountIds.remove(grp.id) }
                        else { store.collapsedAccountIds.insert(grp.id) }
                    }) {
                        HStack(spacing: 6) {
                            Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundColor(.secondary)
                            Text(grp.title)
                                .font(.system(size: 12, weight: .semibold))
                                .lineLimit(1)
                            Spacer()
                            Text("\(grp.items.count) 项")
                                .font(.system(size: 10.5).monospacedDigit())
                                .foregroundColor(.secondary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    if !isCollapsed {
                        VStack(spacing: 6) {
                            ForEach(grp.items) { item in
                                QuotaPoolRow(
                                    item: item,
                                    isSyncing: store.isSyncing,
                                    canDelete: store.isOnline && item.pool.builtin != true && item.pool.id != "flow_free_images" && (item.pool.syncSource ?? "").isEmpty,
                                    onInspect: {
                                        store.selectedPoolId = item.pool.id
                                        store.selectedTab = .ledger
                                    },
                                    onRefreshOne: {
                                        if let src = item.pool.syncSource, !src.isEmpty {
                                            Task { await store.syncNow(sources: [src]) }
                                        }
                                    },
                                    onOpenPage: {
                                        store.openSourcePage(item.pool.syncSource)
                                    },
                                    onDelete: {
                                        Task { await store.deleteCustomPool(item.pool.id) }
                                    }
                                )
                            }
                        }
                    }
                }
                .padding(8)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Color.primary.opacity(0.045))
                )
            }

            // Quick single-source sync bar
            HStack(spacing: 6) {
                ForEach(["quota_colab", "quota_flow", "quota_drive", "quota_aistudio"], id: \.self) { src in
                    Button(action: { Task { await store.syncNow(sources: [src]) } }) {
                        Text("查 \(QuotaFmt.sourceShort(src))")
                            .font(.system(size: 11, weight: .medium))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: 6, style: .continuous)
                                    .fill(Color.primary.opacity(0.06))
                            )
                    }
                    .buttonStyle(.plain)
                    .disabled(store.isSyncing)
                }
            }
        }
    }

    private func accountChip(title: String, value: String) -> some View {
        let active = store.selectedAccountFilter == value
        return Button(action: { store.selectedAccountFilter = value }) {
            Text(title)
                .font(.system(size: 11, weight: active ? .semibold : .regular))
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(
                    Capsule().fill(active ? Color.primary.opacity(0.14) : Color.primary.opacity(0.05))
                )
        }
        .buttonStyle(.plain)
    }
}

struct QuotaPoolRow: View {
    let item: PoolReport
    let isSyncing: Bool
    let canDelete: Bool
    let onInspect: () -> Void
    let onRefreshOne: () -> Void
    let onOpenPage: () -> Void
    let onDelete: () -> Void

    var body: some View {
        let accent = QuotaFmt.accentColor(for: item)
        let pct = item.month.limit > 0 ? min(1.0, max(0.0, Double(item.month.percentUsed) / 100.0)) : 0.0

        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(accent)
                    .frame(width: 3, height: 14)

                Text(QuotaFmt.displayName(item))
                    .font(.system(size: 12, weight: .semibold))
                    .lineLimit(1)

                if item.pool.syncSource == "quota_colab", (item.pool.meta?.activeSessions ?? 0) > 0 {
                    Text("计费中")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Capsule().fill(Color.red))
                } else if item.today.overBudget || item.month.overBudget {
                    Text("超预算")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundColor(.orange)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Capsule().fill(Color.orange.opacity(0.15)))
                }

                Spacer(minLength: 4)

                Text(QuotaFmt.balanceDisplay(item))
                    .font(.system(size: 13, weight: .semibold).monospacedDigit())
                    .foregroundColor(item.account.balance == nil && !(item.pool.syncSource ?? "").isEmpty ? .secondary : .primary)

                if let src = item.pool.syncSource, !src.isEmpty {
                    Button(action: onRefreshOne) {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 10.5))
                            .foregroundColor(.secondary)
                            .frame(width: 18, height: 18)
                    }
                    .buttonStyle(.plain)
                    .disabled(isSyncing)
                    .help("仅刷新 \(item.pool.name)")
                } else if canDelete {
                    Button(action: onDelete) {
                        Image(systemName: "trash")
                            .font(.system(size: 10))
                            .foregroundColor(.secondary)
                            .frame(width: 18, height: 18)
                    }
                    .buttonStyle(.plain)
                    .help("删除自定义配额池")
                }
            }

            HStack(spacing: 6) {
                Text(QuotaFmt.subline(item))
                    .font(.system(size: 10.5).monospacedDigit())
                    .foregroundColor(.secondary)
                    .lineLimit(1)
                Spacer()
                Button(action: onOpenPage) {
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 9.5))
                        .foregroundColor(.secondary)
                }
                .buttonStyle(.plain)
                .help("在浏览器打开官方页")
            }
            .padding(.leading, 9)

            if item.month.limit > 0 {
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        RoundedRectangle(cornerRadius: 2)
                            .fill(Color.primary.opacity(0.08))
                        RoundedRectangle(cornerRadius: 2)
                            .fill(item.month.overBudget ? Color.red : accent)
                            .frame(width: max(pct > 0 ? 4 : 0, geo.size.width * pct))
                    }
                }
                .frame(height: 3.5)
                .padding(.leading, 9)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(Color.primary.opacity(0.035))
        )
        .contentShape(Rectangle())
        .onTapGesture { onInspect() }
    }
}

// MARK: - Tab 2: Compute Call, Queue & Smart Routing

struct QuotaCallTab: View {
    @ObservedObject var store: QuotaStore

    var body: some View {
        let colabOn = (store.tasks?.colab?.isConnected ?? false) || store.activeColabSessions > 0
        let routeTip = store.advice?.bestChannel?.summary ?? store.effectiveTopAdvice.detail

        // Smart routing recommendation banner
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 5) {
                Image(systemName: "sparkles")
                    .font(.system(size: 10.5))
                    .foregroundColor(QuotaFmt.cobalt)
                Text("最优调用建议")
                    .font(.system(size: 11.5, weight: .semibold))
                Spacer()
            }
            Text(routeTip.isEmpty ? "短镜优先走会月底重置的 Flow 积分，多图角色一致镜头切 Colab FastH3。" : routeTip)
                .font(.system(size: 10.5))
                .foregroundColor(.secondary)
                .lineLimit(3)
        }
        .padding(9)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(QuotaFmt.cobalt.opacity(0.07)))

        // Colab GPU Runtime Controls
        VStack(alignment: .leading, spacing: 7) {
            HStack {
                Text("Colab GPU 运行时控制")
                    .font(.system(size: 12, weight: .semibold))
                Spacer()
                Text(colabOn ? "运行中 · 计费" : "已停表")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(colabOn ? .white : Color(red: 0.14, green: 0.65, blue: 0.36))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Capsule().fill(colabOn ? Color.red : Color(red: 0.14, green: 0.65, blue: 0.36).opacity(0.14)))
            }
            Text(store.tasks?.colab?.statusText ?? (colabOn ? "运行时已连接" : "0 活跃会话 · 未消耗 CU"))
                .font(.system(size: 10.5))
                .foregroundColor(.secondary)
                .lineLimit(1)

            HStack(spacing: 6) {
                Button(action: { Task { await store.startColabNow() } }) {
                    Text(store.isStartingColab ? "启动中…" : "开机并抓隧道")
                        .font(.system(size: 11, weight: .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 5)
                }
                .buttonStyle(.borderedProminent)
                .tint(QuotaFmt.cobalt)
                .disabled(store.isStartingColab || store.isStoppingColab)

                Button(action: { Task { await store.stopColabNow() } }) {
                    Text(store.isStoppingColab ? "停表中…" : "一键关机停表")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.red)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 5)
                        .background(RoundedRectangle(cornerRadius: 6).strokeBorder(Color.red.opacity(0.45), lineWidth: 1))
                }
                .buttonStyle(.plain)
                .disabled(store.isStartingColab || store.isStoppingColab)
            }
        }
        .padding(9)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.primary.opacity(0.045)))

        // Direct Call Shortcuts
        VStack(alignment: .leading, spacing: 6) {
            Text("直达调用入口")
                .font(.system(size: 12, weight: .semibold))
            HStack(spacing: 6) {
                callShortcut(title: "Flow 免费图", sub: "0积分 · 每日刷新", sourceId: "quota_flow")
                callShortcut(title: "Flow 生视频", sub: "优先用月度积分", sourceId: "quota_flow")
                callShortcut(title: "Colab H3", sub: "L4 多图出片", sourceId: "quota_colab")
            }
        }
        .padding(9)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.primary.opacity(0.045)))

        // Live Pushed Task Queue & Auto Usage Attribution
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("近期调用队列与自动计账")
                    .font(.system(size: 12, weight: .semibold))
                Spacer()
                let runN = store.tasks?.summary?.running ?? 0
                let qN = store.tasks?.summary?.queued ?? 0
                let doneN = store.tasks?.summary?.todayCompleted ?? 0
                Text(runN > 0 || qN > 0 ? "跑 \(runN) · 待 \(qN)" : "今日完成 \(doneN) 条")
                    .font(.system(size: 10.5).monospacedDigit())
                    .foregroundColor(runN > 0 ? QuotaFmt.cobalt : .secondary)
            }

            let jobs = store.tasks?.jobs ?? []
            if jobs.isEmpty {
                Text("在 Chrome 扩展「调用与队列」提交 FastH3 或 Flow 任务后，进度与实扣余量将实时推送至此。")
                    .font(.system(size: 11))
                    .foregroundColor(.secondary)
                    .padding(.vertical, 8)
            } else {
                VStack(spacing: 6) {
                    ForEach(jobs.prefix(6)) { job in
                        HStack(alignment: .top, spacing: 8) {
                            Text(job.runner == "google_flow" ? (job.mode == "flow_image" ? "Flow免费图" : "Flow视频") : "FastH3")
                                .font(.system(size: 9.5, weight: .semibold))
                                .padding(.horizontal, 5)
                                .padding(.vertical, 2)
                                .background(RoundedRectangle(cornerRadius: 4).fill(job.runner == "google_flow" ? QuotaFmt.cobalt.opacity(0.14) : Color.primary.opacity(0.08)))
                                .foregroundColor(job.runner == "google_flow" ? QuotaFmt.cobalt : .primary)

                            VStack(alignment: .leading, spacing: 2) {
                                Text(job.label ?? job.id)
                                    .font(.system(size: 11.5, weight: .medium))
                                    .lineLimit(1)
                                Text(job.statusText ?? job.status ?? "")
                                    .font(.system(size: 10))
                                    .foregroundColor(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            if let usage = job.usageRecorded, let amt = usage.amount, amt > 0 {
                                let label = usage.method == "free_count"
                                    ? "0积分·\(QuotaFmt.num(amt))\(usage.unit ?? "")"
                                    : "-\(QuotaFmt.num(amt)) \(usage.unit ?? "")"
                                Text(label)
                                    .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                                    .foregroundColor(usage.method == "free_count" ? Color(red: 0.14, green: 0.62, blue: 0.42) : QuotaFmt.cobalt)
                            }
                        }
                        .padding(7)
                        .background(RoundedRectangle(cornerRadius: 7).fill(Color.primary.opacity(0.035)))
                    }
                }
            }
        }
        .padding(9)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.primary.opacity(0.045)))
    }

    private func callShortcut(title: String, sub: String, sourceId: String) -> some View {
        Button(action: { store.openSourcePage(sourceId) }) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 11, weight: .semibold))
                    .lineLimit(1)
                Text(sub)
                    .font(.system(size: 9.5))
                    .foregroundColor(.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 7)
            .padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 7).fill(Color.primary.opacity(0.05)))
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Tab 3: Daily / Monthly Ledger

struct QuotaLedgerTab: View {
    @ObservedObject var store: QuotaStore

    var body: some View {
        // Pool switcher
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(store.visiblePools) { item in
                    let sel = item.pool.id == store.activePool?.pool.id
                    Button(action: { store.selectedPoolId = item.pool.id }) {
                        Text(item.pool.name)
                            .font(.system(size: 11, weight: sel ? .semibold : .regular))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(
                                RoundedRectangle(cornerRadius: 6, style: .continuous)
                                    .fill(sel ? Color.primary.opacity(0.13) : Color.primary.opacity(0.05))
                            )
                    }
                    .buttonStyle(.plain)
                }
            }
        }

        if let active = store.activePool {
            let u = active.pool.unit
            // Today & Month compact cards
            HStack(spacing: 8) {
                statMiniCard(
                    title: "今日剩余",
                    value: active.today.limit > 0 ? "\(QuotaFmt.num(active.today.signedRemaining)) \(u)" : "已用 \(QuotaFmt.num(active.today.used))",
                    sub: "已用 \(QuotaFmt.num(active.today.used)) / \(QuotaFmt.num(active.today.limit))",
                    over: active.today.overBudget
                )
                statMiniCard(
                    title: "本月剩余",
                    value: active.month.limit > 0 ? "\(QuotaFmt.num(active.month.signedRemaining)) \(u)" : "已用 \(QuotaFmt.num(active.month.used))",
                    sub: "已用 \(QuotaFmt.num(active.month.used)) / \(QuotaFmt.num(active.month.limit))",
                    over: active.month.overBudget
                )
            }

            if active.pool.syncSource == "quota_colab", let bal = active.account.balance, bal > 0 {
                let l4Hours = Int(floor(bal / 2.0))
                let a100Hours = Int(floor(bal / 11.8))
                HStack(spacing: 6) {
                    Image(systemName: "cpu")
                        .font(.system(size: 10.5))
                        .foregroundColor(QuotaFmt.cobalt)
                    Text("按当前余额估算可跑：L4 约 \(l4Hours) h · A100 约 \(a100Hours) h")
                        .font(.system(size: 10.5).monospacedDigit())
                        .foregroundColor(.secondary)
                    Spacer()
                }
                .padding(.horizontal, 9)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(QuotaFmt.cobalt.opacity(0.08))
                )
            }

            // 7-Day Bar Chart
            if let chart = active.dailyChart7, !chart.isEmpty {
                let maxV = max(chart.map(\.used).max() ?? 0, 1)
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("近 7 日消耗趋势")
                            .font(.system(size: 11.5, weight: .semibold))
                        Spacer()
                        Text("日均 \(QuotaFmt.num(active.account.avg7Daily)) \(u)")
                            .font(.system(size: 10.5).monospacedDigit())
                            .foregroundColor(.secondary)
                    }
                    HStack(alignment: .bottom, spacing: 6) {
                        ForEach(Array(chart.enumerated()), id: \.element.id) { idx, pt in
                            let isToday = idx == chart.count - 1
                            let hRatio = pt.used > 0 ? max(0.08, min(1.0, pt.used / maxV)) : 0.04
                            VStack(spacing: 3) {
                                Text(pt.used > 0 ? QuotaFmt.num(pt.used) : "0")
                                    .font(.system(size: 9.5).monospacedDigit())
                                    .foregroundColor(.secondary)
                                    .lineLimit(1)
                                RoundedRectangle(cornerRadius: 3)
                                    .fill(pt.used == 0 ? Color.primary.opacity(0.09) : isToday ? QuotaFmt.cobalt : Color.primary.opacity(0.45))
                                    .frame(height: 54 * hRatio)
                                Text(pt.shortLabel)
                                    .font(.system(size: 9.5).monospacedDigit())
                                    .foregroundColor(.secondary)
                            }
                            .frame(maxWidth: .infinity)
                        }
                    }
                    .frame(height: 84, alignment: .bottom)
                }
                .padding(9)
                .background(
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(Color.primary.opacity(0.045))
                )
            }

            // Period Switcher
            HStack(spacing: 6) {
                ForEach(LedgerPeriod.allCases, id: \.self) { p in
                    let sel = store.ledgerPeriod == p
                    Button(action: { store.ledgerPeriod = p }) {
                        Text(p.rawValue)
                            .font(.system(size: 11, weight: sel ? .semibold : .regular))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .background(
                                RoundedRectangle(cornerRadius: 6).fill(sel ? Color.primary.opacity(0.12) : Color.clear)
                            )
                    }
                    .buttonStyle(.plain)
                }
                Spacer()
            }

            // Rows
            VStack(spacing: 0) {
                switch store.ledgerPeriod {
                case .daily:
                    ForEach((active.dailyRows ?? []).prefix(14)) { row in
                        HStack {
                            Text(row.dateKey)
                                .font(.system(size: 11.5).monospacedDigit())
                            Spacer()
                            Text("用 \(QuotaFmt.num(row.used))")
                                .font(.system(size: 11.5).monospacedDigit())
                                .foregroundColor(.secondary)
                                .frame(width: 82, alignment: .trailing)
                            Text("余 \(QuotaFmt.num(row.signedRemaining))")
                                .font(.system(size: 11.5, weight: .medium).monospacedDigit())
                                .foregroundColor(row.overBudget ? .red : .primary)
                                .frame(width: 88, alignment: .trailing)
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 6)
                        Divider().opacity(0.35)
                    }
                case .monthly:
                    ForEach((active.monthlyRows ?? []).prefix(12)) { row in
                        HStack {
                            Text(row.monthKey)
                                .font(.system(size: 11.5).monospacedDigit())
                            Spacer()
                            Text("用 \(QuotaFmt.num(row.used))")
                                .font(.system(size: 11.5).monospacedDigit())
                                .foregroundColor(.secondary)
                                .frame(width: 82, alignment: .trailing)
                            Text("余 \(QuotaFmt.num(row.signedRemaining))")
                                .font(.system(size: 11.5, weight: .medium).monospacedDigit())
                                .foregroundColor(row.overBudget ? .red : .primary)
                                .frame(width: 88, alignment: .trailing)
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 6)
                        Divider().opacity(0.35)
                    }
                case .events:
                    let evs = active.recentEvents ?? []
                    if evs.isEmpty {
                        Text("暂无变动流水")
                            .font(.system(size: 11.5))
                            .foregroundColor(.secondary)
                            .padding(.vertical, 18)
                    } else {
                        ForEach(evs.prefix(15)) { ev in
                            HStack(alignment: .top, spacing: 8) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(ev.note ?? ev.kind)
                                        .font(.system(size: 11))
                                        .lineLimit(2)
                                    Text(QuotaFmt.shortEventTime(ev.ts))
                                        .font(.system(size: 10).monospacedDigit())
                                        .foregroundColor(.secondary)
                                }
                                Spacer()
                                let prefix = ev.kind == "usage" ? "-" : ev.kind == "topup" ? "+" : ""
                                Text("\(prefix)\(QuotaFmt.num(ev.amount)) \(u)")
                                    .font(.system(size: 11.5, weight: .medium).monospacedDigit())
                                    .foregroundColor(ev.kind == "topup" ? .green : .primary)
                                if store.isOnline {
                                    Button(action: { Task { await store.deleteEvent(ev.id) } }) {
                                        Image(systemName: "trash")
                                            .font(.system(size: 9.5))
                                            .foregroundColor(.secondary)
                                            .frame(width: 18, height: 18)
                                    }
                                    .buttonStyle(.plain)
                                    .help("删除此流水并回退余量")
                                }
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 6)
                            Divider().opacity(0.35)
                        }
                    }
                }
            }
            .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(Color.primary.opacity(0.04))
            )
        }
    }

    private func statMiniCard(title: String, value: String, sub: String, over: Bool) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title)
                .font(.system(size: 10.5))
                .foregroundColor(.secondary)
            Text(value)
                .font(.system(size: 14, weight: .semibold).monospacedDigit())
                .foregroundColor(over ? .red : .primary)
                .lineLimit(1)
            Text(sub)
                .font(.system(size: 10).monospacedDigit())
                .foregroundColor(.secondary)
                .lineLimit(1)
        }
        .padding(9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(Color.primary.opacity(0.045))
        )
    }
}

// MARK: - Tab 3: Quick Record, Auto-Sync & Add Custom Pool

struct QuotaActionsTab: View {
    @ObservedObject var store: QuotaStore

    var body: some View {
        // Auto-sync frequency selector
        VStack(alignment: .leading, spacing: 6) {
            Text("后台定时主动同步")
                .font(.system(size: 12, weight: .semibold))
            HStack(spacing: 6) {
                ForEach([(0, "关闭"), (30, "30分钟"), (120, "2小时"), (360, "6小时")], id: \.0) { (mins, label) in
                    let active = (store.report?.effectiveAutoSyncMinutes ?? 0) == mins
                    Button(action: { Task { await store.setAutoSync(minutes: mins) } }) {
                        Text(label)
                            .font(.system(size: 11, weight: active ? .semibold : .regular))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: 6)
                                    .fill(active ? QuotaFmt.cobalt.opacity(0.2) : Color.primary.opacity(0.06))
                            )
                            .foregroundColor(active ? QuotaFmt.cobalt : .primary)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(9)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color.primary.opacity(0.045)))

        // Quick calibrate / record
        VStack(alignment: .leading, spacing: 8) {
            Text("快捷记账 / 校准（\(store.activePool?.pool.name ?? "当前池")）")
                .font(.system(size: 12, weight: .semibold))

            HStack(spacing: 6) {
                ForEach([("calibrate", "校准余量"), ("usage", "记消耗"), ("topup", "充值到账")], id: \.0) { (k, label) in
                    let sel = store.recordKind == k
                    Button(action: { store.recordKind = k }) {
                        Text(label)
                            .font(.system(size: 11, weight: sel ? .semibold : .regular))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 4)
                            .background(RoundedRectangle(cornerRadius: 6).fill(sel ? Color.primary.opacity(0.14) : Color.primary.opacity(0.05)))
                    }
                    .buttonStyle(.plain)
                }
            }

            HStack(spacing: 6) {
                TextField("数值", text: $store.recordAmountText)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12))
                TextField("备注（可选）", text: $store.recordNoteText)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12))
            }

            Button(action: { Task { await store.submitQuickRecord() } }) {
                Text("提交写入账本")
                    .font(.system(size: 11.5, weight: .semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 5)
            }
            .buttonStyle(.borderedProminent)
            .tint(QuotaFmt.cobalt)
        }
        .padding(9)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color.primary.opacity(0.045)))

        // Add custom AI quota pool
        VStack(alignment: .leading, spacing: 8) {
            Text("新增自定义 AI 配额池")
                .font(.system(size: 12, weight: .semibold))

            HStack(spacing: 6) {
                TextField("名称（如 OpenRouter）", text: $store.newPoolName)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12))
                TextField("单位", text: $store.newPoolUnit)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12))
                    .frame(width: 68)
            }

            HStack(spacing: 6) {
                TextField("当前余量", text: $store.newPoolBalance)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12))
                TextField("日限额", text: $store.newPoolDaily)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12))
                TextField("月限额", text: $store.newPoolMonthly)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12))
            }

            Button(action: { Task { await store.createCustomPool() } }) {
                Text("创建配额池")
                    .font(.system(size: 11.5, weight: .medium))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 4)
            }
            .buttonStyle(.bordered)
        }
        .padding(9)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color.primary.opacity(0.045)))
    }
}

// MARK: - Floating Panel & AppDelegate

final class FloatingQuotaPanel: NSPanel {
    var onEscape: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) {
        onEscape?()
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private static let kTopRightXKey = "ultraquota.panelTopRightX"
    private static let kTopRightYKey = "ultraquota.panelTopRightY"

    let store = QuotaStore()
    var panel: FloatingQuotaPanel!
    var statusItem: NSStatusItem!
    private var pushServer: LocalPushServer?
    private var isProgrammaticMove = false
    private let collapsedSize = NSSize(width: 262, height: 38)
    private let expandedSize = NSSize(width: 408, height: 576)

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        if CommandLine.arguments.contains("--expanded") {
            store.isExpanded = true
        }
        if CommandLine.arguments.contains("--tab=call") {
            store.selectedTab = .call
        }
        setupPanel()
        setupStatusBar()
        startLocalPushServer()

        store.onLayoutChanged = { [weak self] in
            self?.updatePanelSize(animated: true)
            self?.rebuildStatusMenu()
        }
        store.onSummaryChanged = { [weak self] in
            self?.updateStatusBarTitle()
            self?.rebuildStatusMenu()
        }

        store.startPolling()
    }

    func applicationWillTerminate(_ notification: Notification) {
        pushServer?.stop()
    }

    private func startLocalPushServer() {
        let srv = LocalPushServer { [weak self] report, pushedTasks, pushedAdvice in
            Task { @MainActor [weak self] in
                self?.store.applyPushedReport(report, tasks: pushedTasks, advice: pushedAdvice)
            }
        }
        srv.start()
        self.pushServer = srv
    }

    private func savedTopRightRect(size: NSSize) -> NSRect? {
        let d = UserDefaults.standard
        guard d.object(forKey: Self.kTopRightXKey) != nil,
              d.object(forKey: Self.kTopRightYKey) != nil else {
            return nil
        }
        let maxX = CGFloat(d.double(forKey: Self.kTopRightXKey))
        let maxY = CGFloat(d.double(forKey: Self.kTopRightYKey))
        let rect = NSRect(x: maxX - size.width, y: maxY - size.height, width: size.width, height: size.height)
        // Verify saved anchor is still visible on a connected display
        let onAnyScreen = NSScreen.screens.contains { screen in
            screen.visibleFrame.insetBy(dx: -40, dy: -40).contains(NSPoint(x: maxX - 20, y: maxY - 20))
        }
        return onAnyScreen ? rect : nil
    }

    private func savePanelAnchor() {
        guard !isProgrammaticMove, let panel else { return }
        let d = UserDefaults.standard
        d.set(Double(panel.frame.maxX), forKey: Self.kTopRightXKey)
        d.set(Double(panel.frame.maxY), forKey: Self.kTopRightYKey)
    }

    private func clearSavedPanelAnchor() {
        let d = UserDefaults.standard
        d.removeObject(forKey: Self.kTopRightXKey)
        d.removeObject(forKey: Self.kTopRightYKey)
    }

    private func setupPanel() {
        let initialSize = store.isExpanded ? expandedSize : collapsedSize
        let initialFrame = savedTopRightRect(size: initialSize) ?? defaultTopRightRect(size: initialSize)
        panel = FloatingQuotaPanel(
            contentRect: initialFrame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isFloatingPanel = true
        panel.level = store.isAlwaysOnTop ? .floating : .normal
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isMovableByWindowBackground = true
        panel.hidesOnDeactivate = false
        panel.onEscape = { [weak self] in
            self?.store.setExpanded(false)
        }

        NotificationCenter.default.addObserver(
            forName: NSWindow.didMoveNotification,
            object: panel,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.savePanelAnchor()
            }
        }

        let root = QuotaHUDRootView(
            store: store,
            onSnapTopRight: { [weak self] in self?.snapToTopRight() },
            onHideToMenuBar: { [weak self] in self?.hideFloatingPanel() },
            onTogglePin: { [weak self] in self?.togglePin() }
        )
        let hosting = NSHostingView(rootView: root)
        hosting.frame = NSRect(origin: .zero, size: initialSize)
        hosting.autoresizingMask = [.width, .height]
        panel.contentView = hosting
        panel.orderFrontRegardless()
    }

    private func socialHudCocoaFrame() -> NSRect? {
        guard let primaryH = NSScreen.screens.first?.frame.height,
              let wins = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }
        for w in wins {
            let owner = w[kCGWindowOwnerName as String] as? String ?? ""
            guard owner == "社媒巡检" || owner == "SocialWatcherHUD",
                  let b = w[kCGWindowBounds as String] as? [String: Any],
                  let x = b["X"] as? CGFloat,
                  let y = b["Y"] as? CGFloat,
                  let width = b["Width"] as? CGFloat,
                  let height = b["Height"] as? CGFloat,
                  width >= 150, height >= 30 else {
                continue
            }
            // Convert CG top-left coordinates to Cocoa bottom-left coordinates
            let cocoaY = primaryH - y - height
            return NSRect(x: x, y: cocoaY, width: width, height: height)
        }
        return nil
    }

    private func defaultTopRightRect(size: NSSize) -> NSRect {
        let screen = NSScreen.main ?? NSScreen.screens.first
        let vf = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let rightMargin: CGFloat = 14
        let x = vf.maxX - size.width - rightMargin
        var y = vf.maxY - size.height - 14
        var candidate = NSRect(x: x, y: y, width: size.width, height: size.height)

        if let social = socialHudCocoaFrame(), candidate.intersects(social.insetBy(dx: -6, dy: -6)) {
            // Place cleanly 10px below 社媒巡检 so the two capsules stack without overlapping
            y = social.minY - size.height - 10
            if y < vf.minY + 12 {
                y = vf.maxY - size.height - 60
            }
            candidate = NSRect(x: x, y: y, width: size.width, height: size.height)
        }
        return candidate
    }

    private func updatePanelSize(animated: Bool) {
        let newSize = store.isExpanded ? expandedSize : collapsedSize
        let old = panel.frame
        let topRightX = old.maxX
        let topRightY = old.maxY
        var target = NSRect(
            x: topRightX - newSize.width,
            y: topRightY - newSize.height,
            width: newSize.width,
            height: newSize.height
        )
        if let vf = (panel.screen ?? NSScreen.main)?.visibleFrame {
            if target.minX < vf.minX + 8 { target.origin.x = vf.minX + 8 }
            if target.maxX > vf.maxX - 8 { target.origin.x = vf.maxX - 8 - target.width }
            if target.minY < vf.minY + 8 { target.origin.y = vf.minY + 8 }
            if target.maxY > vf.maxY - 8 { target.origin.y = vf.maxY - 8 - target.height }
        }
        isProgrammaticMove = true
        panel.setFrame(target, display: true, animate: animated)
        isProgrammaticMove = false
        if store.isExpanded {
            panel.orderFrontRegardless()
        }
    }

    private func snapToTopRight() {
        clearSavedPanelAnchor()
        let sz = store.isExpanded ? expandedSize : collapsedSize
        isProgrammaticMove = true
        panel.setFrame(defaultTopRightRect(size: sz), display: true, animate: true)
        isProgrammaticMove = false
        panel.orderFrontRegardless()
    }

    private func hideFloatingPanel() {
        panel.orderOut(nil)
        rebuildStatusMenu()
    }

    private func showFloatingPanel(expand: Bool? = nil) {
        if let expand { store.setExpanded(expand) }
        panel.orderFrontRegardless()
        rebuildStatusMenu()
    }

    private func togglePin() {
        store.isAlwaysOnTop.toggle()
        panel.level = store.isAlwaysOnTop ? .floating : .normal
        rebuildStatusMenu()
    }

    // MARK: - Menu Bar Status Item

    private func setupStatusBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        updateStatusBarTitle()
        rebuildStatusMenu()
    }

    private func updateStatusBarTitle() {
        guard let btn = statusItem.button else { return }
        let symName = store.activeColabSessions > 0
            ? "exclamationmark.triangle.fill"
            : "gauge.with.dots.needle.67percent"
        if let img = NSImage(systemSymbolName: symName, accessibilityDescription: "算力余量") {
            img.isTemplate = true
            btn.image = img
        }
        if store.activeColabSessions > 0 {
            btn.title = " 计费中"
        } else if store.overBudgetCount > 0 {
            btn.title = " 超额"
        } else {
            btn.title = ""
        }
    }

    private func rebuildStatusMenu() {
        let menu = NSMenu()
        let isVisible = panel.isVisible

        let toggleVis = NSMenuItem(
            title: isVisible ? (store.isExpanded ? "缩小为右上角胶囊" : "展开算力余量面板") : "显示右上角浮窗",
            action: #selector(menuToggleMain),
            keyEquivalent: ""
        )
        toggleVis.target = self
        menu.addItem(toggleVis)

        if isVisible {
            let hideItem = NSMenuItem(title: "隐藏浮窗（仅留状态栏）", action: #selector(menuHide), keyEquivalent: "")
            hideItem.target = self
            menu.addItem(hideItem)
        }

        let snapItem = NSMenuItem(title: "浮窗归位到右上角", action: #selector(menuSnap), keyEquivalent: "")
        snapItem.target = self
        menu.addItem(snapItem)

        let pinItem = NSMenuItem(
            title: store.isAlwaysOnTop ? "取消窗口置顶" : "恢复窗口置顶",
            action: #selector(menuTogglePin),
            keyEquivalent: ""
        )
        pinItem.target = self
        menu.addItem(pinItem)

        menu.addItem(.separator())

        let syncAll = NSMenuItem(title: "立即同步 4 项账号余量", action: #selector(menuSyncAll), keyEquivalent: "r")
        syncAll.target = self
        menu.addItem(syncAll)

        let syncColab = NSMenuItem(title: "仅查 Colab 算力点", action: #selector(menuSyncColab), keyEquivalent: "")
        syncColab.target = self
        menu.addItem(syncColab)

        let syncFlow = NSMenuItem(title: "仅查 Google Flow 积分", action: #selector(menuSyncFlow), keyEquivalent: "")
        syncFlow.target = self
        menu.addItem(syncFlow)

        let openDash = NSMenuItem(title: "打开完整网页看板", action: #selector(menuOpenDashboard), keyEquivalent: "")
        openDash.target = self
        menu.addItem(openDash)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "退出 算力余量", action: #selector(menuQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    @objc private func menuToggleMain() {
        if !panel.isVisible {
            showFloatingPanel(expand: true)
        } else {
            store.toggleExpanded()
        }
    }

    @objc private func menuHide() { hideFloatingPanel() }
    @objc private func menuSnap() { showFloatingPanel(); snapToTopRight() }
    @objc private func menuTogglePin() { togglePin() }
    @objc private func menuSyncAll() { Task { await store.syncNow(sources: nil) } }
    @objc private func menuSyncColab() { Task { await store.syncNow(sources: ["quota_colab"]) } }
    @objc private func menuSyncFlow() { Task { await store.syncNow(sources: ["quota_flow"]) } }
    @objc private func menuOpenDashboard() { store.openWebWorkbench() }
    @objc private func menuQuit() { NSApp.terminate(nil) }
}

// MARK: - Entry Point

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.run()
}
