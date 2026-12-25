import { isTauri } from "@tauri-apps/api/core";

/** True inside the Tauri desktop shell. Lives apart from the engine bridge so the core views need no scientific engine module. */
export function isDesktopHost(): boolean {
  return isTauri();
}
