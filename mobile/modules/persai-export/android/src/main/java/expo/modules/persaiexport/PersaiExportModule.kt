package expo.modules.persaiexport

import android.app.Activity
import android.content.Context
import android.content.Intent
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.Serializable

internal data class NewDocument(val name: String, val mime: String) : Serializable

// Only the requested filename and type cross into Android. The app rechecks access
// and rebuilds the content after the picker closes, before writing to this URI.
internal object LocalDocument : AppContextActivityResultContract<NewDocument, String?> {
  override fun createIntent(context: Context, input: NewDocument) =
    Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = input.mime
      putExtra(Intent.EXTRA_TITLE, input.name)
      putExtra(Intent.EXTRA_LOCAL_ONLY, true)
    }

  override fun parseResult(input: NewDocument, resultCode: Int, intent: Intent?): String? =
    if (resultCode == Activity.RESULT_OK) intent?.dataString.orEmpty() else null
}

class PersaiExportModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PersaiExport")

    lateinit var picker: AppContextActivityResultLauncher<NewDocument, String?>
    RegisterActivityContracts {
      picker = registerForActivityResult(LocalDocument)
    }
    AsyncFunction("createDocumentAsync") Coroutine { name: String, mime: String ->
      picker.launch(NewDocument(name, mime))
    }
  }
}
