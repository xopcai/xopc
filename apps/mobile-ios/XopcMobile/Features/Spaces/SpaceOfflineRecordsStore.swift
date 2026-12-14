import Foundation
import SQLite3

private let sqliteTransient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

private final class SQLiteHandleBox: @unchecked Sendable {
    let pointer: OpaquePointer
    init(_ pointer: OpaquePointer) {
        self.pointer = pointer
    }

    deinit { sqlite3_close(pointer) }
}

/// Actor-isolated native SQLite3 offline cache & FIFO mutation queue for Space `client.records`.
/// Isolated per gateway account scope; requires zero third-party dependencies.
actor SpaceOfflineRecordsStore {
    static let shared = SpaceOfflineRecordsStore()

    private let baseDirectory: URL
    private var openHandles: [String: SQLiteHandleBox] = [:]

    init(baseDirectory: URL? = nil) {
        if let baseDirectory {
            self.baseDirectory = baseDirectory
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            self.baseDirectory = appSupport.appendingPathComponent("xopc-space-records", isDirectory: true)
        }
    }

    func listRecords(scope: String, extensionID: String, collection: String, includeDeleted: Bool = false) -> [SpaceRecordDTO] {
        guard let databaseHandle = database(for: scope) else { return [] }
        let deletedFilter = includeDeleted ? "" : "AND deleted_at_ms IS NULL"
        let sql = """
        SELECT extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms
        FROM cached_records
        WHERE extension_id = ? AND collection = ? \(deletedFilter)
        ORDER BY updated_at_ms DESC, record_id ASC
        """

        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(databaseHandle, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return [] }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: extensionID)
        bindText(stmt, index: 2, value: collection)

        var results: [SpaceRecordDTO] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            results.append(readRecordRow(stmt))
        }
        return results
    }

    func saveServerRecords(scope: String, records: [SpaceRecordDTO]) {
        guard !records.isEmpty, let databaseHandle = database(for: scope) else { return }
        exec(databaseHandle, "BEGIN IMMEDIATE")
        defer { exec(databaseHandle, "COMMIT") }
        let sql = """
        INSERT INTO cached_records (extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(extension_id, collection, record_id) DO UPDATE SET
          data_json = excluded.data_json,
          version = excluded.version,
          updated_at_ms = excluded.updated_at_ms,
          updated_by = excluded.updated_by,
          deleted_at_ms = excluded.deleted_at_ms
        """
        for record in records {
            var stmt: OpaquePointer?
            guard sqlite3_prepare_v2(databaseHandle, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { continue }
            bindText(stmt, index: 1, value: record.extensionId)
            bindText(stmt, index: 2, value: record.collection)
            bindText(stmt, index: 3, value: record.recordId)
            bindText(stmt, index: 4, value: record.dataJSON)
            sqlite3_bind_int(stmt, 5, Int32(record.version))
            sqlite3_bind_int64(stmt, 6, record.updatedAtMs)
            bindText(stmt, index: 7, value: record.updatedBy)
            if let deleted = record.deletedAtMs {
                sqlite3_bind_int64(stmt, 8, deleted)
            } else {
                sqlite3_bind_null(stmt, 8)
            }
            sqlite3_step(stmt)
            sqlite3_finalize(stmt)
        }
    }

    /// Optimistically writes locally and enqueues an idempotent mutation for sync.
    func enqueueUpsert(
        scope: String,
        extensionID: String,
        collection: String,
        recordID: String?,
        dataJSON: String,
        clientMutationID: String = UUID().uuidString
    ) -> SpaceRecordDTO {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let effectiveID = recordID?.isEmpty == false ? recordID! : "rec_\(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16))"
        let existing = getRecord(scope: scope, extensionID: extensionID, collection: collection, recordID: effectiveID)
        let expectedVersion = existing?.version
        let optimistic = SpaceRecordDTO(
            extensionId: extensionID,
            collection: collection,
            recordId: effectiveID,
            dataJSON: dataJSON,
            version: (existing?.version ?? 0) + 1,
            updatedAtMs: nowMs,
            updatedBy: "user",
            deletedAtMs: nil
        )
        saveServerRecords(scope: scope, records: [optimistic])
        insertPendingMutation(
            scope: scope,
            extensionID: extensionID,
            mutation: SpaceRecordMutationItem(
                clientMutationId: clientMutationID,
                operation: "upsert",
                collection: collection,
                recordId: effectiveID,
                dataJSON: dataJSON,
                expectedVersion: expectedVersion,
                createdAtMs: nowMs
            )
        )
        return optimistic
    }

    func enqueueDelete(
        scope: String,
        extensionID: String,
        collection: String,
        recordID: String,
        clientMutationID: String = UUID().uuidString
    ) -> SpaceRecordDTO? {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        guard let existing = getRecord(scope: scope, extensionID: extensionID, collection: collection, recordID: recordID) else {
            return nil
        }
        let deleted = SpaceRecordDTO(
            extensionId: extensionID,
            collection: collection,
            recordId: recordID,
            dataJSON: existing.dataJSON,
            version: existing.version + 1,
            updatedAtMs: nowMs,
            updatedBy: "user",
            deletedAtMs: nowMs
        )
        saveServerRecords(scope: scope, records: [deleted])
        insertPendingMutation(
            scope: scope,
            extensionID: extensionID,
            mutation: SpaceRecordMutationItem(
                clientMutationId: clientMutationID,
                operation: "delete",
                collection: collection,
                recordId: recordID,
                dataJSON: nil,
                expectedVersion: existing.version,
                createdAtMs: nowMs
            )
        )
        return deleted
    }

    func pendingMutations(scope: String, extensionID: String) -> [SpaceRecordMutationItem] {
        guard let databaseHandle = database(for: scope) else { return [] }
        let sql = "SELECT client_mutation_id, op, collection, record_id, data_json, expected_version, created_at_ms FROM pending_mutations WHERE extension_id = ? ORDER BY created_at_ms ASC, rowid ASC"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(databaseHandle, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return [] }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: extensionID)
        var items: [SpaceRecordMutationItem] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            let clientMutationId = readText(stmt, index: 0)
            let operation = readText(stmt, index: 1)
            let collection = readText(stmt, index: 2)
            let recordId = readText(stmt, index: 3)
            let dataJSON = sqlite3_column_type(stmt, 4) == SQLITE_NULL ? nil : readText(stmt, index: 4)
            let expectedVersion = sqlite3_column_type(stmt, 5) == SQLITE_NULL ? nil : Int(sqlite3_column_int(stmt, 5))
            let createdAtMs = sqlite3_column_int64(stmt, 6)
            items.append(SpaceRecordMutationItem(
                clientMutationId: clientMutationId,
                operation: operation,
                collection: collection,
                recordId: recordId,
                dataJSON: dataJSON,
                expectedVersion: expectedVersion,
                createdAtMs: createdAtMs
            ))
        }
        return items
    }

    func pendingMutationCount(scope: String, extensionID: String) -> Int {
        pendingMutations(scope: scope, extensionID: extensionID).count
    }

    func purgeExtension(scope: String, extensionID: String) {
        guard let databaseHandle = database(for: scope) else { return }
        exec(databaseHandle, "BEGIN IMMEDIATE")
        defer { exec(databaseHandle, "COMMIT") }
        for table in ["cached_records", "pending_mutations", "sync_conflicts"] {
            var stmt: OpaquePointer?
            if sqlite3_prepare_v2(databaseHandle, "DELETE FROM \(table) WHERE extension_id = ?", -1, &stmt, nil) == SQLITE_OK, let stmt {
                bindText(stmt, index: 1, value: extensionID)
                sqlite3_step(stmt)
                sqlite3_finalize(stmt)
            }
        }
    }
}

extension SpaceOfflineRecordsStore {
    func applySyncResponse(scope: String, extensionID: String, response: SpaceRecordsSyncResponseDTO) {
        guard let databaseHandle = database(for: scope) else { return }
        let appliedRecords = response.applied.map(\.record)
        let conflictServerRecords = response.conflicts.map(\.serverRecord)
        saveServerRecords(scope: scope, records: appliedRecords + conflictServerRecords)

        let settledIDs = Set(response.applied.map(\.clientMutationId) + response.conflicts.map(\.clientMutationId))
        exec(databaseHandle, "BEGIN IMMEDIATE")
        defer { exec(databaseHandle, "COMMIT") }
        for id in settledIDs {
            var delStmt: OpaquePointer?
            if sqlite3_prepare_v2(databaseHandle, "DELETE FROM pending_mutations WHERE extension_id = ? AND client_mutation_id = ?", -1, &delStmt, nil) == SQLITE_OK, let delStmt {
                bindText(delStmt, index: 1, value: extensionID)
                bindText(delStmt, index: 2, value: id)
                sqlite3_step(delStmt)
                sqlite3_finalize(delStmt)
            }
        }
        for conflict in response.conflicts {
            let clientJSON: String? = conflict.clientData.flatMap { raw in
                let obj = raw.foundationObject
                guard JSONSerialization.isValidJSONObject(obj) else { return nil }
                return (try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]))
                    .flatMap { String(data: $0, encoding: .utf8) }
            }
            let serverJSON = (try? JSONEncoder().encode(conflict.serverRecord)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
            var ins: OpaquePointer?
            let sql = """
            INSERT OR REPLACE INTO sync_conflicts (extension_id, client_mutation_id, collection, record_id, server_record_json, client_data_json, client_op)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """
            if sqlite3_prepare_v2(databaseHandle, sql, -1, &ins, nil) == SQLITE_OK, let ins {
                bindText(ins, index: 1, value: extensionID)
                bindText(ins, index: 2, value: conflict.clientMutationId)
                bindText(ins, index: 3, value: conflict.collection)
                bindText(ins, index: 4, value: conflict.recordId)
                bindText(ins, index: 5, value: serverJSON)
                if let clientJSON {
                    bindText(ins, index: 6, value: clientJSON)
                } else {
                    sqlite3_bind_null(ins, 6)
                }
                bindText(ins, index: 7, value: conflict.clientOp)
                sqlite3_step(ins)
                sqlite3_finalize(ins)
            }
        }
    }

    func conflicts(scope: String, extensionID: String) -> [SpaceRecordConflictItem] {
        guard let databaseHandle = database(for: scope) else { return [] }
        let sql = "SELECT client_mutation_id, collection, record_id, server_record_json, client_data_json, client_op FROM sync_conflicts WHERE extension_id = ?"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(databaseHandle, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return [] }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: extensionID)
        var out: [SpaceRecordConflictItem] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            let id = readText(stmt, index: 0)
            let collection = readText(stmt, index: 1)
            let recordId = readText(stmt, index: 2)
            let serverRaw = readText(stmt, index: 3)
            let clientDataJSON = sqlite3_column_type(stmt, 4) == SQLITE_NULL ? nil : readText(stmt, index: 4)
            let clientOp = readText(stmt, index: 5)
            if let data = serverRaw.data(using: .utf8),
               let serverRecord = try? JSONDecoder().decode(SpaceRecordDTO.self, from: data)
            {
                out.append(SpaceRecordConflictItem(
                    clientMutationId: id,
                    collection: collection,
                    recordId: recordId,
                    serverRecord: serverRecord,
                    clientDataJSON: clientDataJSON,
                    clientOp: clientOp
                ))
            }
        }
        return out
    }

    func resolveConflictKeepServer(scope: String, extensionID: String, clientMutationID: String) {
        guard let databaseHandle = database(for: scope) else { return }
        var stmt: OpaquePointer?
        if sqlite3_prepare_v2(databaseHandle, "DELETE FROM sync_conflicts WHERE extension_id = ? AND client_mutation_id = ?", -1, &stmt, nil) == SQLITE_OK, let stmt {
            bindText(stmt, index: 1, value: extensionID)
            bindText(stmt, index: 2, value: clientMutationID)
            sqlite3_step(stmt)
            sqlite3_finalize(stmt)
        }
    }

    func resolveConflictKeepClient(scope: String, extensionID: String, conflict: SpaceRecordConflictItem) {
        resolveConflictKeepServer(scope: scope, extensionID: extensionID, clientMutationID: conflict.clientMutationId)
        if conflict.clientOp == "upsert", let json = conflict.clientDataJSON {
            _ = enqueueUpsert(
                scope: scope,
                extensionID: extensionID,
                collection: conflict.collection,
                recordID: conflict.recordId,
                dataJSON: json
            )
        } else if conflict.clientOp == "delete" {
            _ = enqueueDelete(
                scope: scope,
                extensionID: extensionID,
                collection: conflict.collection,
                recordID: conflict.recordId
            )
        }
    }

    private func getRecord(scope: String, extensionID: String, collection: String, recordID: String) -> SpaceRecordDTO? {
        guard let databaseHandle = database(for: scope) else { return nil }
        let sql = "SELECT extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms FROM cached_records WHERE extension_id = ? AND collection = ? AND record_id = ?"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(databaseHandle, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return nil }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: extensionID)
        bindText(stmt, index: 2, value: collection)
        bindText(stmt, index: 3, value: recordID)
        return sqlite3_step(stmt) == SQLITE_ROW ? readRecordRow(stmt) : nil
    }

    private func insertPendingMutation(scope: String, extensionID: String, mutation: SpaceRecordMutationItem) {
        guard let databaseHandle = database(for: scope) else { return }
        let sql = """
        INSERT OR IGNORE INTO pending_mutations (extension_id, client_mutation_id, op, collection, record_id, data_json, expected_version, created_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(databaseHandle, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: extensionID)
        bindText(stmt, index: 2, value: mutation.clientMutationId)
        bindText(stmt, index: 3, value: mutation.operation)
        bindText(stmt, index: 4, value: mutation.collection)
        bindText(stmt, index: 5, value: mutation.recordId)
        if let json = mutation.dataJSON {
            bindText(stmt, index: 6, value: json)
        } else {
            sqlite3_bind_null(stmt, 6)
        }
        if let version = mutation.expectedVersion {
            sqlite3_bind_int(stmt, 7, Int32(version))
        } else {
            sqlite3_bind_null(stmt, 7)
        }
        sqlite3_bind_int64(stmt, 8, mutation.createdAtMs)
        sqlite3_step(stmt)
    }
}

extension SpaceOfflineRecordsStore {
    private func database(for scope: String) -> OpaquePointer? {
        let key = safeScope(scope)
        if let existing = openHandles[key] {
            return existing.pointer
        }
        try? FileManager.default.createDirectory(at: baseDirectory, withIntermediateDirectories: true)
        let dbURL = baseDirectory.appendingPathComponent("\(key).sqlite")
        var handle: OpaquePointer?
        guard sqlite3_open(dbURL.path, &handle) == SQLITE_OK, let handle else { return nil }
        exec(handle, "PRAGMA journal_mode = WAL;")
        exec(handle, """
        CREATE TABLE IF NOT EXISTS cached_records (
          extension_id TEXT NOT NULL,
          collection TEXT NOT NULL,
          record_id TEXT NOT NULL,
          data_json TEXT NOT NULL,
          version INTEGER NOT NULL,
          updated_at_ms INTEGER NOT NULL,
          updated_by TEXT NOT NULL,
          deleted_at_ms INTEGER,
          PRIMARY KEY (extension_id, collection, record_id)
        );
        CREATE TABLE IF NOT EXISTS pending_mutations (
          extension_id TEXT NOT NULL,
          client_mutation_id TEXT NOT NULL,
          op TEXT NOT NULL,
          collection TEXT NOT NULL,
          record_id TEXT NOT NULL,
          data_json TEXT,
          expected_version INTEGER,
          created_at_ms INTEGER NOT NULL,
          PRIMARY KEY (extension_id, client_mutation_id)
        );
        CREATE TABLE IF NOT EXISTS sync_conflicts (
          extension_id TEXT NOT NULL,
          client_mutation_id TEXT NOT NULL,
          collection TEXT NOT NULL,
          record_id TEXT NOT NULL,
          server_record_json TEXT NOT NULL,
          client_data_json TEXT,
          client_op TEXT NOT NULL,
          PRIMARY KEY (extension_id, client_mutation_id)
        );
        """)
        openHandles[key] = SQLiteHandleBox(handle)
        return handle
    }

    private func exec(_ databaseHandle: OpaquePointer, _ sql: String) {
        sqlite3_exec(databaseHandle, sql, nil, nil, nil)
    }

    private func bindText(_ stmt: OpaquePointer, index: Int32, value: String) {
        sqlite3_bind_text(stmt, index, (value as NSString).utf8String, -1, sqliteTransient)
    }

    private func readText(_ stmt: OpaquePointer, index: Int32) -> String {
        guard let cString = sqlite3_column_text(stmt, index) else { return "" }
        return String(cString: cString)
    }

    private func readRecordRow(_ stmt: OpaquePointer) -> SpaceRecordDTO {
        SpaceRecordDTO(
            extensionId: readText(stmt, index: 0),
            collection: readText(stmt, index: 1),
            recordId: readText(stmt, index: 2),
            dataJSON: readText(stmt, index: 3),
            version: Int(sqlite3_column_int(stmt, 4)),
            updatedAtMs: sqlite3_column_int64(stmt, 5),
            updatedBy: readText(stmt, index: 6),
            deletedAtMs: sqlite3_column_type(stmt, 7) == SQLITE_NULL ? nil : sqlite3_column_int64(stmt, 7)
        )
    }

    private func safeScope(_ raw: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        let cleaned = String(raw.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" })
        return cleaned.isEmpty ? "default" : cleaned
    }
}
