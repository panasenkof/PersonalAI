import { createTinyASRSpeechToText } from "../tinyasr-native";

const mockApi = {
  start: jest.fn(), discard: jest.fn(), push: jest.fn(), finish: jest.fn(), file: jest.fn(),
};
jest.mock("expo-modules-core", () => ({
  ...jest.requireActual("expo-modules-core"),
  requireNativeModule: (name: string) => name === "PersaiTinyASR" ? mockApi :
    jest.requireActual("expo-modules-core").requireNativeModule(name),
}));

test("the final pass replaces provisional words, including when stopped during push", async () => {
  mockApi.push.mockResolvedValue('[{"type":"partial","open":[],"tail":[{"text":"Мир"}]},{"type":"eou","p":0.95},{"type":"quiet","ms":1000}]');
  mockApi.finish.mockResolvedValue('[{"type":"commit","words":[{"text":"Мир!"}]}]');
  const decoder = createTinyASRSpeechToText();
  decoder.streamInsert(new Float32Array([0.25]));
  decoder.streamStop();
  const events = [];
  for await (const event of decoder.stream()) events.push(event);
  expect(events).toEqual([
    { committed: "", nonCommitted: "Мир", end: true },
    { committed: "Мир!", nonCommitted: "", end: false },
  ]);
  expect(mockApi.discard).toHaveBeenCalledTimes(1);
});

test("only the chosen file window crosses JNI and joined punctuation stays attached", async () => {
  const pcm = new Float32Array([0.5, 0.25, 0]);
  mockApi.file.mockResolvedValue('[[{"text":"Дом"},{"text":".","join":true}],[{"text":"Парк."}]]');
  const decoder = createTinyASRSpeechToText();
  expect(await decoder.transcribe(pcm.subarray(1, 2), { language: "ru" })).toBe("Дом. Парк.");
  expect(mockApi.file.mock.calls[0][0]).toEqual(new Uint8Array(new Float32Array([0.25]).buffer));
});

test("only a full second without speech ends a dictation, whatever the end of a sentence", async () => {
  const replies = [
    '[{"type":"partial","open":[],"tail":[{"text":"Купить"}]},{"type":"quiet","ms":0}]',
    '[{"type":"eou","p":0.99},{"type":"quiet","ms":240}]',
    '[{"type":"commit","words":[{"text":"Купить."}]},{"type":"quiet","ms":960}]',
    '[{"type":"partial","open":[],"tail":[{"text":"Хлеб"}]},{"type":"quiet","ms":0}]',
    '[{"type":"eou","p":0.01},{"type":"quiet","ms":1000}]',
  ];
  mockApi.push.mockReset();
  replies.forEach(reply => mockApi.push.mockResolvedValueOnce(reply));
  mockApi.finish.mockResolvedValue("[]");
  const decoder = createTinyASRSpeechToText();
  replies.forEach(() => decoder.streamInsert(new Float32Array([0.25])));
  decoder.streamStop();
  const ends = [];
  for await (const event of decoder.stream()) ends.push([event.committed, event.nonCommitted, event.end]);
  expect(ends).toEqual([
    ["", "Купить", false], ["Купить.", "", false], ["Купить.", "Хлеб", false], ["Купить.", "Хлеб", true],
    ["Купить.", "", false],
  ]);
});
