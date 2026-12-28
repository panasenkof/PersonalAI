import { joinTranscript, resampleTo16k, tinyasrErrorMessage, tinyasrSupported, TINYASR_CHOICES, tinyasrFileChunks, TINYASR_RATE, MAX_TINYASR_FILE_SECONDS } from "../tinyasr-core";

test("Russian pack only", () => {
  expect(TINYASR_CHOICES.map(c => c.id)).toEqual(["en-ru-uk"]);
});
test("TinyASR needs Android API 26+", () => {
  expect(tinyasrSupported("android", 33)).toBe(true);
  expect(tinyasrSupported("android", 25)).toBe(false);
  expect(tinyasrSupported("ios", "17.2")).toBe(false);
  expect(tinyasrSupported("ios", "16.7")).toBe(false);
  expect(tinyasrSupported("web", 1)).toBe(false);
});
test("audio at another rate is resampled to 16 kHz", () => {
  const input = new Float32Array(48000).map((_, i) => i / 48000);
  const out = resampleTo16k(input, 48000);
  expect(out.length).toBe(16000);
  expect(Math.abs(out[8000] - 0.5)).toBeLessThan(0.001);
  const same = new Float32Array([1, 2]);
  expect(resampleTo16k(same, 16000)).toBe(same);
});
test("streaming text joins the finalized and in-progress parts", () => {
  expect(joinTranscript(" Купить молоко ", " и хлеб")).toBe("Купить молоко и хлеб");
  expect(joinTranscript("", "")).toBe("");
});
test("errors name the stage, the reason and the code", () => {
  expect(tinyasrErrorMessage(new Error("Unable to resolve host huggingface.co"), "download")).toContain("нет связи с huggingface.co");
  expect(tinyasrErrorMessage(new Error("ENOSPC: no space left"), "download")).toContain("не хватает места");
  expect(tinyasrErrorMessage(Object.assign(new Error("busy"), { code: "RESOURCE_BUSY" }), "recognize")).toContain("Код: «RESOURCE_BUSY: busy»");
  expect(tinyasrErrorMessage(new Error("failed to allocate memory"), "load")).toContain("не хватает памяти");
});

test("F2a: chunk boundaries cover all audio exactly once without a lost tail", () => {
  const samples = 52 * TINYASR_RATE + 5;
  expect(tinyasrFileChunks(samples)).toEqual([
    { start: 0, end: 25 * TINYASR_RATE },
    { start: 25 * TINYASR_RATE, end: 50 * TINYASR_RATE },
    { start: 50 * TINYASR_RATE, end: samples },
  ]);
  const shortTail = 25 * TINYASR_RATE + 123;
  expect(tinyasrFileChunks(shortTail)).toEqual([{ start: 0, end: shortTail }]);
  expect(tinyasrFileChunks(0)).toEqual([]);
  expect(tinyasrFileChunks(MAX_TINYASR_FILE_SECONDS * TINYASR_RATE).at(-1)?.end)
    .toBe(MAX_TINYASR_FILE_SECONDS * TINYASR_RATE);
});
test("F2a: refuse oversized or invalid waveform lengths without truncating samples", () => {
  expect(() => tinyasrFileChunks(MAX_TINYASR_FILE_SECONDS * TINYASR_RATE + 1)).toThrow("20 минут");
  expect(() => tinyasrFileChunks(-1)).toThrow("invalid_tinyasr_sample_count");
  expect(() => tinyasrFileChunks(NaN)).toThrow("invalid_tinyasr_sample_count");
});
