package expo.modules.persaivoice

import android.net.Uri
import android.os.Build
import com.google.mlkit.genai.common.DownloadStatus
import com.google.mlkit.genai.common.FeatureStatus
import com.google.mlkit.genai.common.audio.AudioSource
import com.google.mlkit.genai.speechrecognition.SpeechRecognition
import com.google.mlkit.genai.speechrecognition.SpeechRecognizer
import com.google.mlkit.genai.speechrecognition.SpeechRecognizerOptions
import com.google.mlkit.genai.speechrecognition.SpeechRecognizerResponse
import com.google.mlkit.genai.speechrecognition.speechRecognizerOptions
import com.google.mlkit.genai.speechrecognition.speechRecognizerRequest
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext

/**
 * Russian speech from one audio file, recognised by Google ML Kit on the phone.
 * The better mode is used where the phone has it, the basic one elsewhere.
 * The system keeps the model and shares it between apps.
 */
class PersaiSpeechFileModule : Module() {
  private companion object {
    const val AVAILABLE = "available"
    const val ABSENT = "absent"
    const val UNSUPPORTED = "unsupported"
    val MODES = listOf(SpeechRecognizerOptions.Mode.MODE_ADVANCED, SpeechRecognizerOptions.Mode.MODE_BASIC)
  }

  @Volatile private var work: Job? = null

  private fun client(mode: Int): SpeechRecognizer = SpeechRecognition.getClient(
    speechRecognizerOptions {
      locale = Locale.forLanguageTag("ru-RU")
      preferredMode = mode
    }
  )

  private suspend fun statusOf(mode: Int): Int {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return FeatureStatus.UNAVAILABLE
    var recognizer: SpeechRecognizer? = null
    return try {
      recognizer = client(mode)
      recognizer.checkStatus()
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      FeatureStatus.UNAVAILABLE
    } finally {
      recognizer?.close()
    }
  }

  /** The better mode wins, also when it still has to be downloaded. */
  private suspend fun preferred(): Pair<Int, Int>? {
    for (mode in MODES) {
      val status = statusOf(mode)
      if (status != FeatureStatus.UNAVAILABLE) return mode to status
    }
    return null
  }

  private suspend fun ready(): Int? = MODES.firstOrNull { statusOf(it) == FeatureStatus.AVAILABLE }

  private suspend fun <T> single(block: suspend () -> T): T {
    if (work?.isActive == true) throw CodedException("E_SPEECH_BUSY", "Speech recognition is already running", null)
    work = currentCoroutineContext()[Job]
    try {
      return block()
    } catch (e: CancellationException) {
      throw CodedException("E_SPEECH_STOPPED", "Speech recognition was stopped", null)
    } finally {
      work = null
    }
  }

  override fun definition() = ModuleDefinition {
    Name("PersaiSpeechFile")

    AsyncFunction("status") Coroutine { ->
      when (preferred()?.second) {
        null -> UNSUPPORTED
        FeatureStatus.AVAILABLE -> AVAILABLE
        else -> ABSENT
      }
    }

    AsyncFunction("download") Coroutine { ->
      single {
        val (mode, status) = preferred() ?: throw CodedException("E_SPEECH_UNSUPPORTED", "Not available on this phone", null)
        if (status != FeatureStatus.AVAILABLE) {
          val recognizer = client(mode)
          try {
            recognizer.download().collect {
              if (it is DownloadStatus.DownloadFailed) throw CodedException("E_SPEECH_DOWNLOAD", "Download failed", null)
            }
          } finally {
            recognizer.close()
          }
        }
      }
    }

    AsyncFunction("transcribe") Coroutine { uri: String ->
      single {
        val mode = ready() ?: throw CodedException("E_SPEECH_ABSENT", "The speech model is not downloaded", null)
        val context = appContext.reactContext ?: throw CodedException("E_SPEECH_CONTEXT", "The app is closing", null)
        val recognizer = client(mode)
        val source = AudioSource.fromUri(context, Uri.parse(uri))
        val parts = mutableListOf<String>()
        try {
          recognizer.startRecognition(speechRecognizerRequest { audioSource = source }).collect { response ->
            when (response) {
              is SpeechRecognizerResponse.FinalTextResponse -> response.text.trim().takeIf { it.isNotEmpty() }?.let(parts::add)
              // A half-read recording must never look like a whole one.
              is SpeechRecognizerResponse.ErrorResponse -> throw CodedException("E_SPEECH_FILE", "Could not read the recording", response.e)
              else -> Unit
            }
          }
        } finally {
          source.close()
          recognizer.close()
        }
        parts.joinToString(" ")
      }
    }

    Function("cancel") {
      work?.cancel()
    }

    OnDestroy {
      work?.cancel()
    }
  }
}
