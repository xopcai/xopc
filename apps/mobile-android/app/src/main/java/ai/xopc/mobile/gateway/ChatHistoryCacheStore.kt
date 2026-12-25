package ai.xopc.mobile.gateway

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface ChatHistoryCache {
  fun readHead(gatewayId: String, conversationId: String): String?
  fun writeHead(gatewayId: String, conversationId: String, payload: String)
  fun readPage(gatewayId: String, conversationId: String, transcriptId: String, before: String): String?
  fun writePage(gatewayId: String, conversationId: String, transcriptId: String, before: String, payload: String)
  fun removeConversation(gatewayId: String, conversationId: String)
  fun removeGateway(gatewayId: String)
  fun diskUsageBytes(): Long = 0L
  fun clearAll() {}
}

/**
 * Gateway-scoped encrypted SQLite cache for compact chat histories and older pages.
 * Keeps up to 32 MB / 50 conversation heads and 32 MB / 60 older pages with LRU eviction.
 */
class ChatHistoryCacheStore(context: Context) : ChatHistoryCache {
  private val appContext = context.applicationContext
  private val database = HistoryCacheDatabase(appContext)

  @Synchronized
  override fun readHead(gatewayId: String, conversationId: String): String? {
    if (gatewayId.isBlank() || conversationId.isBlank()) return null
    return runCatching {
      database.readableDatabase.query(
        HEADS_TABLE,
        arrayOf("payload"),
        "gateway_id=? AND conversation_id=?",
        arrayOf(gatewayId, conversationId),
        null, null, null,
      ).use { rows ->
        if (!rows.moveToFirst()) return@use null
        decrypt(aad(gatewayId, conversationId), rows.getBlob(0)).toString(Charsets.UTF_8)
      }
    }.getOrNull()
  }

  @Synchronized
  override fun writeHead(gatewayId: String, conversationId: String, payload: String) {
    if (gatewayId.isBlank() || conversationId.isBlank()) return
    runCatching {
      val bytes = payload.toByteArray(Charsets.UTF_8)
      val db = database.writableDatabase
      if (bytes.size > HEAD_MAX_BYTES) {
        db.delete(HEADS_TABLE, "gateway_id=? AND conversation_id=?", arrayOf(gatewayId, conversationId))
        return
      }
      val encrypted = encrypt(aad(gatewayId, conversationId), bytes)
      val values = ContentValues().apply {
        put("gateway_id", gatewayId)
        put("conversation_id", conversationId)
        put("payload", encrypted)
        put("size_bytes", bytes.size)
        put("updated_at", System.currentTimeMillis())
      }
      db.insertWithOnConflict(HEADS_TABLE, null, values, SQLiteDatabase.CONFLICT_REPLACE)
      pruneHeads(db)
    }
  }

  @Synchronized
  override fun readPage(gatewayId: String, conversationId: String, transcriptId: String, before: String): String? {
    if (gatewayId.isBlank() || conversationId.isBlank() || transcriptId.isBlank() || before.isBlank()) return null
    return runCatching {
      database.readableDatabase.query(
        PAGES_TABLE,
        arrayOf("payload"),
        "gateway_id=? AND conversation_id=? AND transcript_id=? AND before_cursor=?",
        arrayOf(gatewayId, conversationId, transcriptId, before),
        null, null, null,
      ).use { rows ->
        if (!rows.moveToFirst()) return@use null
        decrypt(aad(gatewayId, "$conversationId:$transcriptId:$before"), rows.getBlob(0)).toString(Charsets.UTF_8)
      }
    }.getOrNull()
  }

  @Synchronized
  override fun writePage(gatewayId: String, conversationId: String, transcriptId: String, before: String, payload: String) {
    if (gatewayId.isBlank() || conversationId.isBlank() || transcriptId.isBlank() || before.isBlank()) return
    val bytes = payload.toByteArray(Charsets.UTF_8)
    if (bytes.size > PAGE_MAX_BYTES) return
    runCatching {
      val db = database.writableDatabase
      val encrypted = encrypt(aad(gatewayId, "$conversationId:$transcriptId:$before"), bytes)
      val values = ContentValues().apply {
        put("gateway_id", gatewayId)
        put("conversation_id", conversationId)
        put("transcript_id", transcriptId)
        put("before_cursor", before)
        put("payload", encrypted)
        put("size_bytes", bytes.size)
        put("updated_at", System.currentTimeMillis())
      }
      db.insertWithOnConflict(PAGES_TABLE, null, values, SQLiteDatabase.CONFLICT_REPLACE)
      prunePages(db)
    }
  }

  @Synchronized
  override fun removeConversation(gatewayId: String, conversationId: String) {
    if (gatewayId.isBlank() || conversationId.isBlank()) return
    runCatching {
      val db = database.writableDatabase
      db.delete(HEADS_TABLE, "gateway_id=? AND conversation_id=?", arrayOf(gatewayId, conversationId))
      db.delete(PAGES_TABLE, "gateway_id=? AND conversation_id=?", arrayOf(gatewayId, conversationId))
    }
  }

  @Synchronized
  override fun removeGateway(gatewayId: String) {
    if (gatewayId.isBlank()) return
    runCatching {
      val db = database.writableDatabase
      db.delete(HEADS_TABLE, "gateway_id=?", arrayOf(gatewayId))
      db.delete(PAGES_TABLE, "gateway_id=?", arrayOf(gatewayId))
    }
  }

  @Synchronized
  override fun diskUsageBytes(): Long {
    val dbFile = appContext.getDatabasePath(DB_NAME)
    if (!dbFile.exists()) return 0L
    val rowCount = runCatching {
      database.readableDatabase.rawQuery(
        "SELECT (SELECT COUNT(*) FROM $HEADS_TABLE) + (SELECT COUNT(*) FROM $PAGES_TABLE)",
        null,
      ).use { cursor ->
        if (cursor.moveToFirst()) cursor.getLong(0) else 0L
      }
    }.getOrDefault(0L)
    if (rowCount <= 0L) return 0L
    return listOf(dbFile, File("${dbFile.path}-wal"), File("${dbFile.path}-shm"))
      .filter { it.isFile }
      .sumOf { it.length().coerceAtLeast(0L) }
  }

  @Synchronized
  override fun clearAll() {
    val dbFile = appContext.getDatabasePath(DB_NAME)
    if (!dbFile.exists()) return
    runCatching {
      val db = database.writableDatabase
      db.delete(HEADS_TABLE, null, null)
      db.delete(PAGES_TABLE, null, null)
      runCatching {
        db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use { it.moveToFirst() }
      }
      runCatching {
        db.execSQL("VACUUM")
      }
    }
  }

  private fun pruneHeads(db: SQLiteDatabase) {
    val stale = ArrayList<Pair<String, String>>()
    var keptCount = 0
    var keptBytes = 0L
    db.query(
      HEADS_TABLE,
      arrayOf("gateway_id", "conversation_id", "size_bytes"),
      null, null, null, null, "updated_at DESC",
    ).use { rows ->
      while (rows.moveToNext()) {
        val g = rows.getString(0)
        val c = rows.getString(1)
        val sz = rows.getLong(2)
        if (keptCount < HEAD_MAX_COUNT && keptBytes + sz <= HEAD_TOTAL_BYTES) {
          keptCount++
          keptBytes += sz
        } else {
          stale += g to c
        }
      }
    }
    for ((g, c) in stale) {
      db.delete(HEADS_TABLE, "gateway_id=? AND conversation_id=?", arrayOf(g, c))
    }
  }

  private fun prunePages(db: SQLiteDatabase) {
    val stale = ArrayList<Array<String>>()
    var keptCount = 0
    var keptBytes = 0L
    db.query(
      PAGES_TABLE,
      arrayOf("gateway_id", "conversation_id", "transcript_id", "before_cursor", "size_bytes"),
      null, null, null, null, "updated_at DESC",
    ).use { rows ->
      while (rows.moveToNext()) {
        val key = arrayOf(rows.getString(0), rows.getString(1), rows.getString(2), rows.getString(3))
        val sz = rows.getLong(4)
        if (keptCount < PAGE_MAX_COUNT && keptBytes + sz <= PAGE_TOTAL_BYTES) {
          keptCount++
          keptBytes += sz
        } else {
          stale += key
        }
      }
    }
    for (args in stale) {
      db.delete(PAGES_TABLE, "gateway_id=? AND conversation_id=? AND transcript_id=? AND before_cursor=?", args)
    }
  }

  private fun aad(gatewayId: String, key: String): ByteArray =
    "$gatewayId:$key".toByteArray(Charsets.UTF_8)

  private fun encrypt(aad: ByteArray, plaintext: ByteArray): ByteArray {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, secretKey())
    cipher.updateAAD(aad)
    val iv = cipher.iv
    val ciphertext = cipher.doFinal(plaintext)
    return ByteArray(1 + iv.size + ciphertext.size).apply {
      this[0] = iv.size.toByte()
      iv.copyInto(this, 1)
      ciphertext.copyInto(this, 1 + iv.size)
    }
  }

  private fun decrypt(aad: ByteArray, blob: ByteArray): ByteArray {
    require(blob.size > 16) { "INVALID_HISTORY_CACHE_BLOB" }
    val ivLen = blob[0].toInt() and 0xff
    require(ivLen in 12..16 && blob.size > 1 + ivLen + 16) { "INVALID_HISTORY_CACHE_BLOB" }
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, blob, 1, ivLen))
    cipher.updateAAD(aad)
    return cipher.doFinal(blob, 1 + ivLen, blob.size - 1 - ivLen)
  }

  private fun secretKey(): SecretKey {
    val ks = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return generator.generateKey()
  }

  private class HistoryCacheDatabase(context: Context) : SQLiteOpenHelper(context, DB_NAME, null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
      db.execSQL(
        "CREATE TABLE IF NOT EXISTS $HEADS_TABLE (" +
          "gateway_id TEXT NOT NULL, conversation_id TEXT NOT NULL, payload BLOB NOT NULL, " +
          "size_bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL, " +
          "PRIMARY KEY (gateway_id, conversation_id))",
      )
      db.execSQL(
        "CREATE TABLE IF NOT EXISTS $PAGES_TABLE (" +
          "gateway_id TEXT NOT NULL, conversation_id TEXT NOT NULL, transcript_id TEXT NOT NULL, " +
          "before_cursor TEXT NOT NULL, payload BLOB NOT NULL, size_bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL, " +
          "PRIMARY KEY (gateway_id, conversation_id, transcript_id, before_cursor))",
      )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
  }

  companion object {
    private const val DB_NAME = "chat-history-cache-v1.db"
    private const val HEADS_TABLE = "history_heads"
    private const val PAGES_TABLE = "history_pages"
    private const val KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "xopc-chat-history-cache-v1"
    private const val HEAD_MAX_BYTES = 2 * 1024 * 1024
    private const val HEAD_TOTAL_BYTES = 32L * 1024 * 1024
    private const val HEAD_MAX_COUNT = 50
    private const val PAGE_MAX_BYTES = 2 * 1024 * 1024
    private const val PAGE_TOTAL_BYTES = 32L * 1024 * 1024
    private const val PAGE_MAX_COUNT = 60
  }
}
