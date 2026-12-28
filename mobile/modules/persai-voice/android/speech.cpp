#include <jni.h>
#include <mutex>
#include <string>
#include <vector>
#include "tinyasr.h"

namespace {
std::mutex gate;
tinyasr_models *model = nullptr;
tinyasr_session *live = nullptr;
bool heard = false;  // the voice detector has heard speech in this session

void release() {
  if (live) tinyasr_session_free(live);
  live = nullptr;
  if (model) tinyasr_free(model);
  model = nullptr;
}

jstring error(JNIEnv *env) {
  env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), "TinyASR decoder unavailable");
  return nullptr;
}

jstring decodeFile(JNIEnv *env, const std::vector<float> &pcm) {
  auto *file = tinyasr_file_new(model, "ru", 4, nullptr, 0);
  if (!file) return error(env);
  std::string json = "[";
  tinyasr_file_push(file, pcm.data(), pcm.size());
  tinyasr_file_finish(file);
  while (const char *part = tinyasr_file_next(file)) {
    if (json.size() > 1) json += ',';
    json += part;
  }
  tinyasr_file_free(file);
  json += ']';
  return env->NewStringUTF(json.c_str());
}
}

extern "C" JNIEXPORT jstring JNICALL
Java_expo_modules_persaivoice_TinyDecoder_run(JNIEnv *env, jobject, jint op, jstring root, jbyteArray data) {
  std::lock_guard<std::mutex> lock(gate);
  if (op == 0) { release(); return nullptr; }
  if (op == 4) {
    if (live) tinyasr_session_free(live);
    live = nullptr;
    return nullptr;
  }
  if (!model) {
    const char *path = env->GetStringUTFChars(root, nullptr);
    if (!path) return nullptr;
    std::string dir(path);
    env->ReleaseStringUTFChars(root, path);
    model = tinyasr_load_file((dir + "/en-ru-uk.tzf").c_str(), (dir + "/silero_vad.onnx").c_str(), nullptr, 0);
    if (!model) return error(env);
    tinyasr_set_threads(model, 2);
  }
  if (op == 1) {
    if (live) return error(env);
    heard = false;
    live = tinyasr_session_new(model, "ru", nullptr, 4, 0, nullptr, 0);
    return live ? nullptr : error(env);
  }
  jsize size = data ? env->GetArrayLength(data) : 0;
  if (size % sizeof(float)) return error(env);
  std::vector<float> pcm(size / sizeof(float));
  if (size) env->GetByteArrayRegion(data, 0, size, reinterpret_cast<jbyte *>(pcm.data()));
  if (op == 5) return decodeFile(env, pcm);
  if (!live) return error(env);
  const char *events = op == 3 ? tinyasr_session_finish(live)
                               : tinyasr_session_push(live, pcm.data(), pcm.size());
  if (!events) return error(env);
  std::string json(events);
  if (op == 2) {
    const int64_t quiet = tinyasr_session_quiet_ms(live);
    // Zero before the first full 40 ms frame says nothing about speech.
    if (quiet == 0 && pcm.size() >= 640) heard = true;
    if (heard) {
      json.pop_back();
      if (json.size() > 1) json += ',';
      json += "{\"type\":\"quiet\",\"ms\":" + std::to_string(quiet) + "}]";
    }
  }
  return env->NewStringUTF(json.c_str());
}
