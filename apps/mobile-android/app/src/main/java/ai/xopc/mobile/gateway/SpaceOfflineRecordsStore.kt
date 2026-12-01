package ai.xopc.mobile.gateway

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.util.UUID
import org.json.JSONObject

/**
 * Storage contract for offline Space records, FIFO pending mutations, and version conflicts.
 * Backed by native Android SQLiteOpenHelper on device and in-memory backend in fast JVM unit tests.
 */
interface SpaceOfflineRecordsStore {
  fun listRecords(scope: String, extensionId: String, collection: String, includeDeleted: Boolean = false): List<SpaceRecordDTO>
  fun saveServerRecords(scope: String, records: List<SpaceRecordDTO>)
  fun enqueueUpsert(
    scope: String,
    extensionId: String,
    collection: String,
    recordId: String?,
    dataJson: String,
    clientMutationId: String = UUID.randomUUID().toString(),
  ): SpaceRecordDTO

  fun enqueueDelete(
    scope: String,
    extensionId: String,
    collection: String,
    recordId: String,
    clientMutationId: String = UUID.randomUUID().toString(),
  ): SpaceRecordDTO?

  fun pendingMutations(scope: String, extensionId: String): List<SpaceRecordMutationItem>
  fun pendingMutationCount(scope: String, extensionId: String): Int = pendingMutations(scope, extensionId).size
  fun applySyncResponse(scope: String, extensionId: String, response: SpaceRecordsSyncResponse)
  fun conflicts(scope: String, extensionId: String): List<SpaceRecordConflictItem>
  fun resolveConflictKeepServer(scope: String, extensionId: String, clientMutationId: String)
  fun resolveConflictKeepClient(scope: String, extensionId: String, conflict: SpaceRecordConflictItem)
}

class InMemorySpaceOfflineRecordsStore : SpaceOfflineRecordsStore {
  private val records = linkedMapOf<String, SpaceRecordDTO>()
  private val mutations = mutableListOf<Pair<String, SpaceRecordMutationItem>>()
  private val conflictMap = linkedMapOf<String, SpaceRecordConflictItem>()

  private fun recKey(scope: String, ext: String, col: String, id: String) = "$scope|$ext|$col|$id"
  private fun scopeExtKey(scope: String, ext: String) = "$scope|$ext"

  @Synchronized
  override fun listRecords(scope: String, extensionId: String, collection: String, includeDeleted: Boolean): List<SpaceRecordDTO> =
    records.entries
      .filter { it.key.startsWith("$scope|$extensionId|$collection|") }
      .map { it.value }
      .filter { includeDeleted || it.deletedAtMs == null }
      .sortedWith(compareByDescending<SpaceRecordDTO> { it.updatedAtMs }.thenBy { it.recordId })

  @Synchronized
  override fun saveServerRecords(scope: String, records: List<SpaceRecordDTO>) {
    for (record in records) {
      this.records[recKey(scope, record.extensionId, record.collection, record.recordId)] = record
    }
  }

  @Synchronized
  override fun enqueueUpsert(
    scope: String,
    extensionId: String,
    collection: String,
    recordId: String?,
    dataJson: String,
    clientMutationId: String,
  ): SpaceRecordDTO {
    val now = System.currentTimeMillis()
    val effectiveId = recordId?.takeIf { it.isNotBlank() } ?: "rec_${UUID.randomUUID().toString().replace("-", "").take(16)}"
    val key = recKey(scope, extensionId, collection, effectiveId)
    val existing = records[key]
    val optimistic = SpaceRecordDTO(
      extensionId = extensionId,
      collection = collection,
      recordId = effectiveId,
      dataJson = dataJson,
      version = (existing?.version ?: 0) + 1,
      updatedAtMs = now,
      updatedBy = "user",
      deletedAtMs = null,
    )
    records[key] = optimistic
    val seKey = scopeExtKey(scope, extensionId)
    if (mutations.none { it.first == seKey && it.second.clientMutationId == clientMutationId }) {
      mutations += seKey to SpaceRecordMutationItem(
        clientMutationId = clientMutationId,
        op = "upsert",
        collection = collection,
        recordId = effectiveId,
        dataJson = dataJson,
        expectedVersion = existing?.version,
        createdAtMs = now,
      )
    }
    return optimistic
  }

  @Synchronized
  override fun enqueueDelete(
    scope: String,
    extensionId: String,
    collection: String,
    recordId: String,
    clientMutationId: String,
  ): SpaceRecordDTO? {
    val now = System.currentTimeMillis()
    val key = recKey(scope, extensionId, collection, recordId)
    val existing = records[key] ?: return null
    val deleted = existing.copy(version = existing.version + 1, updatedAtMs = now, updatedBy = "user", deletedAtMs = now)
    records[key] = deleted
    val seKey = scopeExtKey(scope, extensionId)
    if (mutations.none { it.first == seKey && it.second.clientMutationId == clientMutationId }) {
      mutations += seKey to SpaceRecordMutationItem(
        clientMutationId = clientMutationId,
        op = "delete",
        collection = collection,
        recordId = recordId,
        dataJson = null,
        expectedVersion = existing.version,
        createdAtMs = now,
      )
    }
    return deleted
  }

  @Synchronized
  override fun pendingMutations(scope: String, extensionId: String): List<SpaceRecordMutationItem> {
    val seKey = scopeExtKey(scope, extensionId)
    return mutations.filter { it.first == seKey }.map { it.second }
  }

  @Synchronized
  override fun applySyncResponse(scope: String, extensionId: String, response: SpaceRecordsSyncResponse) {
    saveServerRecords(scope, response.applied.map { it.record } + response.conflicts.map { it.serverRecord })
    val settled = (response.applied.map { it.clientMutationId } + response.conflicts.map { it.clientMutationId }).toSet()
    val seKey = scopeExtKey(scope, extensionId)
    mutations.removeAll { it.first == seKey && it.second.clientMutationId in settled }
    for (conflict in response.conflicts) {
      conflictMap["$seKey|${conflict.clientMutationId}"] = conflict
    }
  }

  @Synchronized
  override fun conflicts(scope: String, extensionId: String): List<SpaceRecordConflictItem> {
    val prefix = "${scopeExtKey(scope, extensionId)}|"
    return conflictMap.entries.filter { it.key.startsWith(prefix) }.map { it.value }
  }

  @Synchronized
  override fun resolveConflictKeepServer(scope: String, extensionId: String, clientMutationId: String) {
    conflictMap.remove("${scopeExtKey(scope, extensionId)}|$clientMutationId")
  }

  @Synchronized
  override fun resolveConflictKeepClient(scope: String, extensionId: String, conflict: SpaceRecordConflictItem) {
    resolveConflictKeepServer(scope, extensionId, conflict.clientMutationId)
    if (conflict.clientOp == "upsert" && conflict.clientDataJson != null) {
      enqueueUpsert(scope, extensionId, conflict.collection, conflict.recordId, conflict.clientDataJson)
    } else if (conflict.clientOp == "delete") {
      enqueueDelete(scope, extensionId, conflict.collection, conflict.recordId)
    }
  }

  @Synchronized
  fun purgeExtension(scope: String, extensionId: String) {
    val seKey = scopeExtKey(scope, extensionId)
    val prefix = "$seKey|"
    records.keys.removeAll { it.startsWith(prefix) }
    mutations.removeAll { it.first == seKey }
    conflictMap.keys.removeAll { it.startsWith(prefix) }
  }
}

class AndroidSqliteSpaceOfflineRecordsStore(private val context: Context) : SpaceOfflineRecordsStore {
  private val helpers = mutableMapOf<String, DbHelper>()

  private class DbHelper(context: Context, name: String) : SQLiteOpenHelper(context, name, null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
      db.execSQL("""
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
      """.trimIndent())
      db.execSQL("""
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
      """.trimIndent())
      db.execSQL("""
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
      """.trimIndent())
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
  }

  @Synchronized
  private fun db(scope: String): SQLiteDatabase {
    val safe = scope.map { if (it.isLetterOrDigit() || it == '-' || it == '_') it else '_' }.joinToString("").ifEmpty { "default" }
    val helper = helpers.getOrPut(safe) { DbHelper(context.applicationContext, "xopc_space_records_$safe.db") }
    return helper.writableDatabase.apply { enableWriteAheadLogging() }
  }

  @Synchronized
  override fun listRecords(scope: String, extensionId: String, collection: String, includeDeleted: Boolean): List<SpaceRecordDTO> {
    val sql = if (includeDeleted) {
      "SELECT extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms FROM cached_records WHERE extension_id = ? AND collection = ? ORDER BY updated_at_ms DESC, record_id ASC"
    } else {
      "SELECT extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms FROM cached_records WHERE extension_id = ? AND collection = ? AND deleted_at_ms IS NULL ORDER BY updated_at_ms DESC, record_id ASC"
    }
    val out = mutableListOf<SpaceRecordDTO>()
    db(scope).rawQuery(sql, arrayOf(extensionId, collection)).use { cursor ->
      while (cursor.moveToNext()) {
        out += SpaceRecordDTO(
          extensionId = cursor.getString(0),
          collection = cursor.getString(1),
          recordId = cursor.getString(2),
          dataJson = cursor.getString(3),
          version = cursor.getInt(4),
          updatedAtMs = cursor.getLong(5),
          updatedBy = cursor.getString(6),
          deletedAtMs = if (cursor.isNull(7)) null else cursor.getLong(7),
        )
      }
    }
    return out
  }

  @Synchronized
  override fun saveServerRecords(scope: String, records: List<SpaceRecordDTO>) {
    if (records.isEmpty()) return
    val database = db(scope)
    database.beginTransaction()
    try {
      for (record in records) {
        val cv = ContentValues().apply {
          put("extension_id", record.extensionId)
          put("collection", record.collection)
          put("record_id", record.recordId)
          put("data_json", record.dataJson)
          put("version", record.version)
          put("updated_at_ms", record.updatedAtMs)
          put("updated_by", record.updatedBy)
          if (record.deletedAtMs != null) put("deleted_at_ms", record.deletedAtMs) else putNull("deleted_at_ms")
        }
        database.insertWithOnConflict("cached_records", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
      }
      database.setTransactionSuccessful()
    } finally {
      database.endTransaction()
    }
  }

  @Synchronized
  override fun enqueueUpsert(
    scope: String,
    extensionId: String,
    collection: String,
    recordId: String?,
    dataJson: String,
    clientMutationId: String,
  ): SpaceRecordDTO {
    val now = System.currentTimeMillis()
    val effectiveId = recordId?.takeIf { it.isNotBlank() } ?: "rec_${UUID.randomUUID().toString().replace("-", "").take(16)}"
    val existing = listRecords(scope, extensionId, collection, includeDeleted = true).firstOrNull { it.recordId == effectiveId }
    val optimistic = SpaceRecordDTO(
      extensionId = extensionId,
      collection = collection,
      recordId = effectiveId,
      dataJson = dataJson,
      version = (existing?.version ?: 0) + 1,
      updatedAtMs = now,
      updatedBy = "user",
      deletedAtMs = null,
    )
    saveServerRecords(scope, listOf(optimistic))
    val cv = ContentValues().apply {
      put("extension_id", extensionId)
      put("client_mutation_id", clientMutationId)
      put("op", "upsert")
      put("collection", collection)
      put("record_id", effectiveId)
      put("data_json", dataJson)
      if (existing != null) put("expected_version", existing.version) else putNull("expected_version")
      put("created_at_ms", now)
    }
    db(scope).insertWithOnConflict("pending_mutations", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
    return optimistic
  }

  @Synchronized
  override fun enqueueDelete(
    scope: String,
    extensionId: String,
    collection: String,
    recordId: String,
    clientMutationId: String,
  ): SpaceRecordDTO? {
    val now = System.currentTimeMillis()
    val existing = listRecords(scope, extensionId, collection, includeDeleted = true).firstOrNull { it.recordId == recordId }
      ?: return null
    val deleted = existing.copy(version = existing.version + 1, updatedAtMs = now, updatedBy = "user", deletedAtMs = now)
    saveServerRecords(scope, listOf(deleted))
    val cv = ContentValues().apply {
      put("extension_id", extensionId)
      put("client_mutation_id", clientMutationId)
      put("op", "delete")
      put("collection", collection)
      put("record_id", recordId)
      putNull("data_json")
      put("expected_version", existing.version)
      put("created_at_ms", now)
    }
    db(scope).insertWithOnConflict("pending_mutations", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
    return deleted
  }

  @Synchronized
  override fun pendingMutations(scope: String, extensionId: String): List<SpaceRecordMutationItem> {
    val out = mutableListOf<SpaceRecordMutationItem>()
    db(scope).rawQuery(
      "SELECT client_mutation_id, op, collection, record_id, data_json, expected_version, created_at_ms FROM pending_mutations WHERE extension_id = ? ORDER BY created_at_ms ASC, rowid ASC",
      arrayOf(extensionId),
    ).use { c ->
      while (c.moveToNext()) {
        out += SpaceRecordMutationItem(
          clientMutationId = c.getString(0),
          op = c.getString(1),
          collection = c.getString(2),
          recordId = c.getString(3),
          dataJson = if (c.isNull(4)) null else c.getString(4),
          expectedVersion = if (c.isNull(5)) null else c.getInt(5),
          createdAtMs = c.getLong(6),
        )
      }
    }
    return out
  }

  @Synchronized
  override fun applySyncResponse(scope: String, extensionId: String, response: SpaceRecordsSyncResponse) {
    saveServerRecords(scope, response.applied.map { it.record } + response.conflicts.map { it.serverRecord })
    val settled = (response.applied.map { it.clientMutationId } + response.conflicts.map { it.clientMutationId }).toSet()
    val database = db(scope)
    database.beginTransaction()
    try {
      for (id in settled) {
        database.delete("pending_mutations", "extension_id = ? AND client_mutation_id = ?", arrayOf(extensionId, id))
      }
      for (conflict in response.conflicts) {
        val serverJson = JSONObject()
          .put("extensionId", conflict.serverRecord.extensionId)
          .put("collection", conflict.serverRecord.collection)
          .put("recordId", conflict.serverRecord.recordId)
          .put("dataJson", conflict.serverRecord.dataJson)
          .put("version", conflict.serverRecord.version)
          .put("updatedAtMs", conflict.serverRecord.updatedAtMs)
          .put("updatedBy", conflict.serverRecord.updatedBy)
          .apply { conflict.serverRecord.deletedAtMs?.let { put("deletedAtMs", it) } }
          .toString()
        val cv = ContentValues().apply {
          put("extension_id", extensionId)
          put("client_mutation_id", conflict.clientMutationId)
          put("collection", conflict.collection)
          put("record_id", conflict.recordId)
          put("server_record_json", serverJson)
          if (conflict.clientDataJson != null) put("client_data_json", conflict.clientDataJson) else putNull("client_data_json")
          put("client_op", conflict.clientOp)
        }
        database.insertWithOnConflict("sync_conflicts", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
      }
      database.setTransactionSuccessful()
    } finally {
      database.endTransaction()
    }
  }

  @Synchronized
  override fun conflicts(scope: String, extensionId: String): List<SpaceRecordConflictItem> {
    val out = mutableListOf<SpaceRecordConflictItem>()
    db(scope).rawQuery(
      "SELECT client_mutation_id, collection, record_id, server_record_json, client_data_json, client_op FROM sync_conflicts WHERE extension_id = ?",
      arrayOf(extensionId),
    ).use { c ->
      while (c.moveToNext()) {
        val server = JSONObject(c.getString(3))
        out += SpaceRecordConflictItem(
          clientMutationId = c.getString(0),
          collection = c.getString(1),
          recordId = c.getString(2),
          serverRecord = SpaceRecordDTO(
            extensionId = server.getString("extensionId"),
            collection = server.getString("collection"),
            recordId = server.getString("recordId"),
            dataJson = server.getString("dataJson"),
            version = server.getInt("version"),
            updatedAtMs = server.getLong("updatedAtMs"),
            updatedBy = server.getString("updatedBy"),
            deletedAtMs = if (server.has("deletedAtMs") && !server.isNull("deletedAtMs")) server.getLong("deletedAtMs") else null,
          ),
          clientDataJson = if (c.isNull(4)) null else c.getString(4),
          clientOp = c.getString(5),
        )
      }
    }
    return out
  }

  @Synchronized
  override fun resolveConflictKeepServer(scope: String, extensionId: String, clientMutationId: String) {
    db(scope).delete("sync_conflicts", "extension_id = ? AND client_mutation_id = ?", arrayOf(extensionId, clientMutationId))
  }

  @Synchronized
  override fun resolveConflictKeepClient(scope: String, extensionId: String, conflict: SpaceRecordConflictItem) {
    resolveConflictKeepServer(scope, extensionId, conflict.clientMutationId)
    if (conflict.clientOp == "upsert" && conflict.clientDataJson != null) {
      enqueueUpsert(scope, extensionId, conflict.collection, conflict.recordId, conflict.clientDataJson)
    } else if (conflict.clientOp == "delete") {
      enqueueDelete(scope, extensionId, conflict.collection, conflict.recordId)
    }
  }

  @Synchronized
  fun purgeExtension(scope: String, extensionId: String) {
    val database = db(scope)
    database.beginTransaction()
    try {
      database.delete("cached_records", "extension_id = ?", arrayOf(extensionId))
      database.delete("pending_mutations", "extension_id = ?", arrayOf(extensionId))
      database.delete("sync_conflicts", "extension_id = ?", arrayOf(extensionId))
      database.setTransactionSuccessful()
    } finally {
      database.endTransaction()
    }
  }
}
