/** Fixed codes only: Yandex replies and temporary links never reach the screen, the log or the model. */
export type DiskFailure = "sign_in_again" | "disk_unavailable" | "not_found" | "offline" | "too_large"
  | "file_changed" | "no_space" | "name_taken" | "not_verified";
const MESSAGES: Record<DiskFailure, string> = {
  sign_in_again: "Яндекс Диск просит войти снова. Откройте настройки, «Яндекс Диск».",
  disk_unavailable: "Яндекс Диск сейчас не отдаёт файлы этому приложению. Повторите позже.",
  not_found: "Файл или папка на Яндекс Диске не найдены.",
  offline: "Не удалось связаться с Яндекс Диском. Проверьте интернет и повторите.",
  too_large: "Файл больше допустимого размера.",
  file_changed: "Файл на Диске изменился. Получите список заново.",
  no_space: "На Яндекс Диске не хватает места.",
  name_taken: "На Диске уже много файлов с таким именем. Измените название.",
  not_verified: "Не удалось проверить, сохранён ли файл. Откройте на Диске папку «Приложения» и проверьте сами, прежде чем повторять.",
};
export class DiskError extends Error {
  constructor(readonly code: DiskFailure) { super(MESSAGES[code]); this.name = "DiskError"; }
}
