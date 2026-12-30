import { requireNativeModule } from "expo-modules-core";

type ExportPicker = { createDocumentAsync(name: string): Promise<string | null> };

export function createDocumentAsync(name: string) {
  return requireNativeModule<ExportPicker>("PersaiExport").createDocumentAsync(name);
}
