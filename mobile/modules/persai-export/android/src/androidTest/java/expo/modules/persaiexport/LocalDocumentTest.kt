package expo.modules.persaiexport

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LocalDocumentTest {
  private val context = InstrumentationRegistry.getInstrumentation().targetContext
  private val name = "PersAI-test.md"
  private val document = NewDocument(name, "text/markdown")

  @Test fun onlyLocalOpenableDocument() {
    val request = LocalDocument.createIntent(context, document)
    assertEquals(Intent.ACTION_CREATE_DOCUMENT, request.action)
    assertTrue(request.hasCategory(Intent.CATEGORY_OPENABLE))
    assertEquals("text/markdown", request.type)
    assertTrue(request.getBooleanExtra(Intent.EXTRA_LOCAL_ONLY, false))
    assertEquals(name, request.getStringExtra(Intent.EXTRA_TITLE))
    assertEquals("application/pdf", LocalDocument.createIntent(context, NewDocument("Полис.pdf", "application/pdf")).type)

    val uri = "content://com.android.externalstorage.documents/document/primary%3ADownload%2FPersAI-test.md"
    val result = Intent().setData(Uri.parse(uri)).putExtra("unrelated", "ignored")
    assertNull(LocalDocument.parseResult(document, Activity.RESULT_CANCELED, result))
    assertEquals("", LocalDocument.parseResult(document, Activity.RESULT_OK, Intent()))
    assertEquals(uri, LocalDocument.parseResult(document, Activity.RESULT_OK, result))
  }

  // MediaStore.Downloads is available from API 29. Use our own pending file,
  // leaving the device's existing documents and storage permissions alone.
  @Test @SdkSuppress(minSdkVersion = 29)
  fun returnedAddressCanBeWrittenReadAndDeleted() {
    val resolver = context.contentResolver
    val uri = requireNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, name)
      put(MediaStore.MediaColumns.MIME_TYPE, "text/markdown")
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }))
    try {
      val address = LocalDocument.parseResult(document, Activity.RESULT_OK, Intent().setData(uri))
      assertEquals(uri.toString(), address)
      val file = Uri.parse(requireNotNull(address))
      val text = "# Сводка\n\nПолив утром.\n"
      requireNotNull(resolver.openOutputStream(file)).use { it.write(text.toByteArray()) }
      assertEquals(text, requireNotNull(resolver.openInputStream(file)).bufferedReader().use { it.readText() })
    } finally {
      assertEquals(1, resolver.delete(uri, null, null))
    }
  }
}
