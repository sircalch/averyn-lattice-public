import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Language = "es" | "en";
type Status = { available: true; text: string; bytes: number } | { available: false; reason: string };

const copy = {
  es: {
    open: "Avisos de terceros",
    title: "Avisos y licencias de terceros",
    close: "Cerrar",
    loading: "Cargando…",
    unavailable: "El archivo de avisos no está disponible en esta instalación. Debería estar junto al ejecutable, con el nombre THIRD_PARTY_NOTICES.txt.",
    note: "Revisión técnica, no asesoramiento legal. La licencia de Averyn Lattice aún no está elegida.",
  },
  en: {
    open: "Third-party notices",
    title: "Third-party notices and licences",
    close: "Close",
    loading: "Loading…",
    unavailable: "The notices file is not available in this installation. It should sit next to the executable as THIRD_PARTY_NOTICES.txt.",
    note: "Technical review, not legal advice. The licence of Averyn Lattice has not been chosen yet.",
  },
} as const;

/** Footer entry that shows the notices file shipped with the desktop app. Read-only; the file name is fixed in the backend. */
export function ThirdPartyNotices({ language }: { language: Language }) {
  const t = copy[language];
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus();
  }, []);

  // Focus moves into the dialog once, when it opens; the later arrival of the text must not move it again.
  useEffect(() => {
    if (open) closeButton.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    if (status === null) {
      invoke<Status>("third_party_notices")
        .then((value) => live && setStatus(value))
        .catch(() => live && setStatus({ available: false, reason: "unreadable" }));
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      live = false;
      document.removeEventListener("keydown", onKey);
    };
  }, [open, status, close]);

  return (
    <>
      <button ref={trigger} type="button" className="notices-link" onClick={() => setOpen(true)} aria-haspopup="dialog">
        {t.open}
      </button>
      {open && (
        <div className="notices-overlay">
          <section className="notices-dialog" role="dialog" aria-modal="true" aria-labelledby="notices-title">
            <header>
              <h2 id="notices-title">{t.title}</h2>
              <button ref={closeButton} type="button" onClick={close}>
                {t.close}
              </button>
            </header>
            <p className="notices-note">{t.note}</p>
            {status === null && <p role="status">{t.loading}</p>}
            {status !== null && !status.available && <p role="alert">{t.unavailable}</p>}
            {status !== null && status.available && (
              <pre className="notices-text" tabIndex={0} aria-label={t.title}>
                {status.text}
              </pre>
            )}
          </section>
        </div>
      )}
    </>
  );
}
