package expo.modules.persaivoice

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.URL
import java.security.MessageDigest
import java.util.zip.GZIPInputStream
import javax.net.ssl.HttpsURLConnection

private object TinyDecoder {
  init { System.loadLibrary("persaispeech") }
  external fun run(op: Int, root: String, pcm: ByteArray?): String?
}

private data class Asset(val name: String, val size: Int, val sha: String)
private val assets = listOf(
  Asset("en-ru-uk.tzf", 38257705, "78ab8bfdf294829dcc804ec9403283bb9ce4e69483ea59812c49ea5934b7ee69"),
  Asset("silero_vad.onnx", 2204103, "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31")
)
private const val source = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models/"

class PersaiTinyASRModule : Module() {
  private val base get() = requireNotNull(appContext.reactContext).noBackupFilesDir
  private val root get() = File(base, "tinyasr-7a22af6e")
  private val staging get() = File(base, "tinyasr-install")
  @Volatile private var cancelled = false
  @Volatile private var verified = false

  private fun installed(): Boolean {
    if (!assets.all { File(root, it.name).length() == it.size.toLong() }) return false
    if (!verified) {
      for (asset in assets) {
        val digest = MessageDigest.getInstance("SHA-256")
        File(root, asset.name).inputStream().use { input ->
          val buf = ByteArray(65536)
          while (true) {
            val n = input.read(buf)
            if (n < 0) break
            digest.update(buf, 0, n)
          }
        }
        if (digest.digest().joinToString("") { "%02x".format(it) } != asset.sha) return false
      }
      verified = true
    }
    return true
  }

  private fun install(): Map<String, String> {
    cancelled = false
    if (!installed()) {
      verified = false
      staging.deleteRecursively()
      check(staging.mkdirs())
      var written = 0
      var percent = 0
      try {
        for (asset in assets) {
          val connection = URL(source + asset.name + ".gz").openConnection() as HttpsURLConnection
          connection.connectTimeout = 15000
          connection.readTimeout = 30000
          connection.setRequestProperty("Accept-Encoding", "identity")
          try {
            check(connection.responseCode == 200) { "HTTP ${connection.responseCode}" }
            GZIPInputStream(connection.inputStream.buffered()).use { input ->
              File(staging, asset.name).outputStream().use { output ->
                val buffer = ByteArray(65536)
                var size = 0
                while (true) {
                  check(!cancelled)
                  val n = input.read(buffer)
                  if (n < 0) break
                  size += n
                  check(size <= asset.size)
                  output.write(buffer, 0, n)
                  written += n
                  val next = (written * 99L / assets.sumOf { it.size }).toInt()
                  if (next != percent) {
                    percent = next
                    sendEvent("progress", mapOf("percent" to percent))
                  }
                }
                check(size == asset.size)
              }
            }
          } finally { connection.disconnect() }
        }
        check(!cancelled)
        root.deleteRecursively()
        check(staging.renameTo(root))
        if (!installed() || cancelled) {
          root.deleteRecursively()
          verified = false
          error("TinyASR integrity check failed")
        }
      } finally { staging.deleteRecursively() }
    }
    return mapOf("modelPath" to File(root, assets[0].name).path, "vadPath" to File(root, assets[1].name).path)
  }

  override fun definition() = ModuleDefinition {
    Name("PersaiTinyASR")
    Events("progress")
    AsyncFunction("installed") { installed() }
    AsyncFunction("install") { install() }
    Function("cancel") { cancelled = true }
    AsyncFunction("remove") {
      TinyDecoder.run(0, "", null)
      verified = false
      check(root.deleteRecursively())
      staging.deleteRecursively()
    }
    AsyncFunction("start") { TinyDecoder.run(1, root.path, null) }
    AsyncFunction("push") { pcm: ByteArray -> TinyDecoder.run(2, root.path, pcm) }
    AsyncFunction("finish") { TinyDecoder.run(3, root.path, null) }
    AsyncFunction("discard") { TinyDecoder.run(4, "", null) }
    AsyncFunction("file") { pcm: ByteArray -> TinyDecoder.run(5, root.path, pcm) }
    OnDestroy {
      cancelled = true
      TinyDecoder.run(0, "", null)
    }
  }
}
