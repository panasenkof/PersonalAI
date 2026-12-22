package expo.modules.persaidiagnostics

import java.io.File
import java.io.IOException
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CrashHistoryStoreTest {
  @get:Rule val folder = TemporaryFolder()
  private val privateDir by lazy { folder.newFolder("noBackup") }
  private val cache by lazy { folder.newFolder("cache") }
  private fun open() = CrashHistoryStore(privateDir, cache)
  private val ids = (1..32).map { "1000:$it:5" }

  @Test fun clearPersistsAcrossRestartAndDoesNotMaskANewExit() {
    val store = open()
    val before = store.read(ids)
    assertEquals(32, before.visible.size)
    assertTrue(store.clear(ids, before.revision))
    val reopened = open()
    assertTrue(reopened.read(ids).visible.isEmpty())
    val next = listOf("1000:33:5", "990:1:4")
    val second = reopened.read(next + ids.take(30))
    assertEquals(next.toSet(), second.visible)
    assertTrue(reopened.clear(next + ids.take(30), second.revision))
    assertTrue(open().read(next + ids.take(30)).visible.isEmpty())
  }

  @Test fun clearsOnlyOwnedFilesEvenWithoutSystemHistory() {
    val reports = File(cache, "persai-crash-share").also { it.mkdir() }
    val owned = listOf(File(privateDir, CrashHistoryStore.PENDING), File(privateDir, CrashHistoryStore.TEMPORARY),
      File(reports, "persai-android-crash-1234.json"))
    val other = listOf(File(reports, "unrelated.json"), File(privateDir, "diag-2026-12-22-001.jsonl"),
      File(cache, "persai-android-crash-1234.json"))
    (owned + other).forEach { it.writeText("synthetic-content") }
    val store = open()
    val scope = store.read(emptyList())
    assertTrue(scope.hasFiles)
    assertFalse(scope.revision.contains("synthetic-content"))
    assertTrue(store.clear(emptyList(), scope.revision))
    assertTrue(owned.none { it.exists() })
    assertTrue(other.all { it.readText() == "synthetic-content" })
    assertFalse(open().read(emptyList()).hasFiles)
  }

  @Test fun staleConfirmationCannotDeleteNewFileOrExit() {
    val store = open()
    val scope = store.read(ids)
    val stack = File(privateDir, CrashHistoryStore.PENDING).also { it.writeText("new") }
    assertFalse(store.clear(ids, scope.revision))
    val changed = store.read(ids)
    assertFalse(store.clear(ids.dropLast(1) + "1001:33:4", changed.revision))
    assertEquals("new", stack.readText())
    assertEquals(ids.toSet(), open().read(ids).visible)
  }

  @Test fun failedMarkerWriteDoesNotClaimSuccessOrHideReports() {
    val store = open()
    val scope = store.read(ids)
    File(privateDir, "persai-cleared-exits.tmp").mkdir()
    assertThrows(IOException::class.java) { store.clear(ids, scope.revision) }
    assertEquals(ids.toSet(), open().read(ids).visible)
  }
}
