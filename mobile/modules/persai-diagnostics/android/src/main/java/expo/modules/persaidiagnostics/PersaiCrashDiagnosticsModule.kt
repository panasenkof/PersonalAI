package expo.modules.persaidiagnostics

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.os.Build
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream

/**
 * Existing read-only Android exit-history UI, with one app-private Java stack
 * fallback for system reports without traces. No network/upload or log archive.
 * Binary tombstones and saved Java stacks are exported only on explicit tap.
 */
class PersaiCrashDiagnosticsModule : Module() {
  private fun systemCrashes(): List<ApplicationExitInfo> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return emptyList()
    val context = checkNotNull(appContext.reactContext)
    PersaiJavaCrashCapture.install(context)
    val manager = checkNotNull(context.getSystemService(ActivityManager::class.java))
    return manager.getHistoricalProcessExitReasons(context.packageName, 0, 32)
      .filter {
        it.reason == ApplicationExitInfo.REASON_CRASH_NATIVE ||
          it.reason == ApplicationExitInfo.REASON_CRASH ||
          it.reason == ApplicationExitInfo.REASON_ANR
      }
      .filter { it.timestamp > System.currentTimeMillis() - 7L * 24 * 60 * 60 * 1000 }
  }

  private fun store(): CrashHistoryStore {
    val context = checkNotNull(appContext.reactContext)
    return CrashHistoryStore(context.noBackupFilesDir, context.cacheDir)
  }

  private fun exitId(info: ApplicationExitInfo) = "${info.timestamp}:${info.pid}:${info.reason}"

  private fun history(): Pair<List<ApplicationExitInfo>, CrashHistoryStore.Snapshot> {
    val exits = systemCrashes()
    val snapshot = store().read(exits.map(::exitId))
    return exits.filter { exitId(it) in snapshot.visible } to snapshot
  }

  private fun fields(info: ApplicationExitInfo): Map<String, Any?> = mapOf(
    "timestamp" to info.timestamp.toDouble(),
    "reason" to when (info.reason) {
      ApplicationExitInfo.REASON_CRASH_NATIVE -> "native"
      ApplicationExitInfo.REASON_CRASH -> "java"
      else -> "anr"
    },
    "status" to info.status,
    "importance" to info.importance,
    "description" to (info.description ?: "").take(500)
  )

  override fun definition() = ModuleDefinition {
    Name("PersaiCrashDiagnostics")

    // Register when the Expo module starts; Java failures after startup are captured.
    OnCreate { appContext.reactContext?.let { context -> PersaiJavaCrashCapture.install(context) } }

    Function("crashHistory") {
      val (exits, snapshot) = history()
      mapOf("reports" to exits.map { fields(it) }, "revision" to snapshot.revision,
        "hasFiles" to snapshot.hasFiles)
    }

    AsyncFunction("clearCrashHistory") { expected: String ->
      val ids = systemCrashes().map(::exitId)
      synchronized(PersaiJavaCrashCapture) { store().clear(ids, expected) }
    }

    // Called only after the user explicitly selects an exit report to share.
    // On Android 12+ native tombstones are protobuf, not UTF-8 text.
    Function("getCrashReport") { timestamp: Double ->
      require(timestamp.isFinite() && timestamp >= 0 && timestamp < 9_007_199_254_740_991.0) {
        "invalid_crash_timestamp"
      }
      val info = history().first.firstOrNull { it.timestamp == timestamp.toLong() }
        ?: throw IllegalArgumentException("crash_report_not_found")
      val bytes = ByteArrayOutputStream()
      var truncated = false
      try {
        info.traceInputStream?.use { input ->
          val chunk = ByteArray(8192)
          while (true) {
            val count = input.read(chunk)
            if (count < 0) break
            if (count == 0) continue
            val remaining = 262_144 - bytes.size()
            if (count > remaining) {
              if (remaining > 0) bytes.write(chunk, 0, remaining)
              truncated = true
              break
            }
            bytes.write(chunk, 0, count)
          }
        }
      } catch (_: Exception) {
        // Exit metadata remains useful if Android purged the global tombstone.
        truncated = true
      }
      // Java REASON_CRASH rarely includes an Android system trace. For a matching
      // PID and exit timestamp, use our single private, bounded uncaught stack.
      val systemBytes = bytes.toByteArray()
      val fallback = if (systemBytes.isEmpty() && info.reason == ApplicationExitInfo.REASON_CRASH)
        appContext.reactContext?.let { context -> PersaiJavaCrashCapture.readFor(context, info) }
        else null
      val exported = fallback?.bytes ?: systemBytes
      fields(info) + mapOf(
        "format" to when {
          fallback != null -> "java-stack-utf8"
          info.reason == ApplicationExitInfo.REASON_CRASH_NATIVE &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> "android-native-tombstone-protobuf"
          else -> "system-trace"
        },
        "traceSource" to if (fallback != null) "persai-java-uncaught" else "android-system",
        "traceBase64" to Base64.encodeToString(exported, Base64.NO_WRAP),
        "traceTruncatedOrUnavailable" to (if (fallback != null) fallback.truncated else truncated || exported.isEmpty()),
        "traceAvailable" to exported.isNotEmpty()
      )
    }
  }
}
