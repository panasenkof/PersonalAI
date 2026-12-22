package expo.modules.persaidiagnostics

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/** Android owns ApplicationExitInfo. Remember only cleared exit IDs, never the reports. */
internal class CrashHistoryStore(private val privateDir: File, cacheDir: File) {
  companion object {
    const val PENDING = "persai-pending-java-crash.txt"
    const val TEMPORARY = "persai-pending-java-crash.tmp"
    private val EXPORT = Regex("""persai-android-crash-[0-9]+\.json""")
  }

  private val cleared = File(privateDir, "persai-cleared-exits")
  private val shareDir = File(cacheDir, "persai-crash-share")

  data class Snapshot(val visible: Set<String>, val revision: String, val hasFiles: Boolean)

  private fun reports(): List<File> {
    val exports = if (shareDir.exists()) {
      (shareDir.listFiles() ?: throw IOException("crash_cache_unreadable"))
        .filter { it.isFile && EXPORT.matches(it.name) }
    } else emptyList()
    return (listOf(File(privateDir, PENDING), File(privateDir, TEMPORARY)).filter { it.isFile } + exports)
      .sortedBy { it.name }
  }

  private fun snapshot(ids: List<String>, files: List<File>): Snapshot {
    val hidden = if (cleared.exists()) cleared.readLines().toSet() else emptySet()
    val visible = ids.toSet() - hidden
    // Include local-only files (even on Android < 11) in the confirmation scope.
    val revision = visible.sorted().joinToString(",") + "|" +
      files.joinToString(",") { "${it.name}:${it.lastModified()}:${it.length()}" }
    return Snapshot(visible, revision, files.isNotEmpty())
  }

  fun read(ids: List<String>) = snapshot(ids, reports())

  /** Called under the same lock as Java crash capture. A changed list requires new consent. */
  fun clear(ids: List<String>, expected: String): Boolean {
    val files = reports()
    val current = snapshot(ids, files)
    if (expected != current.revision) return false
    for (file in files) {
      if (!file.delete() && file.exists()) throw IOException("crash_file_delete_failed")
    }
    if (current.visible.isNotEmpty()) {
      // Only IDs still in Android's bounded seven-day window need to be kept.
      val temp = File(privateDir, "persai-cleared-exits.tmp")
      temp.writeText(ids.distinct().joinToString("\n"))
      Files.move(temp.toPath(), cleared.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }
    return true
  }
}
