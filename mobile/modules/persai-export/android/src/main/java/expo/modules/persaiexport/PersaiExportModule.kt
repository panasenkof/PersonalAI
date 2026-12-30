package expo.modules.persaiexport

import android.app.Activity
import android.content.Context
import android.content.Intent
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Only the requested filename crosses into Android. The app rechecks access
// and rebuilds the text after the picker closes, before writing to this URI.
internal object MarkdownDocument : AppContextActivityResultContract<String, String?> {
  override fun createIntent(context: Context, input: String) =
    Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = "text/markdown"
      putExtra(Intent.EXTRA_TITLE, input)
      putExtra(Intent.EXTRA_LOCAL_ONLY, true)
    }

  override fun parseResult(input: String, resultCode: Int, intent: Intent?): String? =
    if (resultCode == Activity.RESULT_OK) intent?.dataString.orEmpty() else null
}

class PersaiExportModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PersaiExport")

    lateinit var picker: AppContextActivityResultLauncher<String, String?>
    RegisterActivityContracts {
      picker = registerForActivityResult(MarkdownDocument)
    }
    AsyncFunction("createDocumentAsync") Coroutine { name: String ->
      picker.launch(name)
    }
  }
}
