import { requireNativeModule } from "expo-modules-core";

type ExportPicker = { createDocumentAsync(name: string, mime: string): Promise<string | null> };

export function createDocumentAsync(name: string, mime: string) {
  return requireNativeModule<ExportPicker>("PersaiExport").createDocumentAsync(name, mime);
}
