import { initTinyASR, getTinyASRStatus } from "../tinyasr";
import { parseRecoveryModels } from "../model-backup-recovery";
import { validProducer } from "../producers";

const mockUnlink = jest.fn();
const mockDelete = jest.fn();
const mockInstalled = jest.fn(async () => false);
jest.mock("../tinyasr-core", () => ({ ...jest.requireActual("../tinyasr-core"), tinyasrSupported: () => true }));
jest.mock("../tinyasr-native", () => ({ nativeSpeech: () => ({ installed: mockInstalled }) }));
jest.mock("react-native-blob-util", () => ({
  __esModule: true, default: { fs: { dirs: { DocumentDir: "/private" },
    exists: async () => true, unlink: (path: string) => mockUnlink(path) } },
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => JSON.stringify({ id: "base", resolved: {
    modelPath: "file:///private/react-native-executorch/old.pte",
    tokenizerPath: "/private/notes.txt", vadModel: { modelPath: "/private/react-native-executorch/../notes.txt" },
  } }),
  deleteItemAsync: (key: string) => mockDelete(key),
}));

test("only the retired voice assets inside the app model directory are removed", async () => {
  await initTinyASR();
  expect(mockUnlink.mock.calls).toEqual([["/private/react-native-executorch/old.pte"]]);
  expect(mockDelete).toHaveBeenCalledWith("pia.voice.whisper.v1");
  expect(getTinyASRStatus().state).toBe("absent");
});
test("old transcripts remain readable but backups cannot reinstall retired models", () => {
  expect(validProducer("audio", "local-whisper")).toBe(true);
  const item = { kind: "tinyasr", id: "en-ru-uk", hashes: { model: "a".repeat(64), vad: "b".repeat(64) } };
  expect(parseRecoveryModels({ version: 1, models: [{ kind: "whisper", id: "base" }, item] }).models).toEqual([item]);
  expect(() => parseRecoveryModels({ version: 1, models: [{ ...item, hashes: { model: item.hashes.model } }] })).toThrow();
});
