import { useCallback, useEffect, useState } from "react";
import { localizeEngineError } from "../core/engineMessages";
import { detectLocalEngine } from "../core/engineBridge";
import {
  confirmEngineInterpreter,
  createManagedRuntime,
  discardEngineInterpreter,
  getEngineConfigStatus,
  getRuntimeStatus,
  removeManagedRuntime,
  resetEngineInterpreter,
  selectEngineInterpreter,
  verifyPendingInterpreter,
  type EngineConfigStatus,
  type RuntimeStatus,
} from "../core/engineSettings";
import { errorMessage } from "../core/errorMessage";

type Language = "es" | "en";

const copy = {
  es: {
    title: "Motor científico: configuración",
    lead: "El intérprete de Python se elige explícitamente. Las consultas de estudios y las exportaciones funcionan sin motor; sólo los cálculos y los ajustes de EOS lo necesitan.",
    desktopOnly: "Requiere la aplicación de escritorio.",
    activeTitle: "1. Intérprete activo (en uso ahora)",
    none: "Ninguno. Las consultas y exportaciones siguen disponibles.",
    source: "Origen efectivo",
    sourceEnv: "Variable de entorno AVERYN_PYTHON_EXECUTABLE (prevalece sobre el archivo)",
    sourceFile: "Archivo de configuración guardado",
    sourceNone: "Sin configuración",
    envOverride: "La variable de entorno prevalece: el archivo guardado no se usará mientras esté definida.",
    pendingTitle: "2. Selección pendiente (no activa)",
    pendingNone: "Ninguna selección pendiente.",
    pendingUnverified: "Seleccionado, todavía no ejecutado. Antes de usarlo, Desktop debe ejecutarlo para comprobar su versión.",
    consentText: (file: string) =>
      `Se ejecutará el Python seleccionado (${file}) para comprobar su versión y si ASE está disponible. Un intérprete es código ejecutable: confirme sólo si reconoce este archivo como suyo.`,
    consentVerify: "Verificar y ejecutar este Python",
    consentCancel: "Cancelar selección",
    pendingVerified: "Verificado. Todavía no está activo: confírmelo para guardarlo.",
    pythonVersion: "Versión de Python",
    aseVersion: "Versión de ASE",
    notReported: "no comprobado",
    savedTitle: "3. Configuración guardada (se aplicará al reiniciar)",
    savedNone: "No hay configuración guardada.",
    savedBad: "Hay una configuración guardada que ya no es válida:",
    savedReady: "Guardada. Reinicie Desktop para usarla.",
    savedApplied: "Aplicada: es el motor activo.",
    restart: "Reinicio requerido: la configuración guardada no está activa todavía. Hasta reiniciar, el motor activo es el anterior.",
    select: "Seleccionar intérprete…",
    confirm: "Confirmar y guardar",
    discard: "Descartar selección",
    reset: "Restablecer configuración",
    resetAsk: "¿Restablecer? Se elimina la configuración guardada. No se modifica el intérprete ni la variable de entorno.",
    resetYes: "Sí, restablecer",
    resetNo: "Cancelar",
    refresh: "Actualizar estado",
    verifyActive: "Verificar motor activo",
    python: "Python",
    ase: "ASE",
    gpaw: "GPAW",
    wsl: "WSL",
    available: "disponible",
    unavailable: "no disponible",
    notChecked: "no verificado",
    capabilities: "Capacidades comprobadas",
    capStudies: "Consulta de estudios y figuras",
    capExports: "Exportaciones",
    capEos: "Ajuste EOS sintético (ASE)",
    capDft: "Cálculos DFT (GPAW)",
    yes: "Sí",
    no: "No",
    notVerified: "No verificado en esta pantalla",
    cancelled: "Selección cancelada. No se ejecutó ningún intérprete.",
    rejected: "Archivo no admitido",
    failed: "La verificación falló",
    saved2: "Configuración guardada. Reinicie Desktop para aplicarla.",
    runtimeTitle: "Entorno científico administrado (opcional)",
    runtimeLead: "Averyn puede crear un entorno aislado en su carpeta de datos, sin modificar el Python que ya tiene. Necesita un Python 3.12 de 64 bits que usted elige.",
    runtimeAbsent: "No hay entorno administrado.",
    runtimeReady: "Entorno administrado listo",
    runtimeOutdated: "El entorno administrado se creó con una lista de paquetes anterior. Repárelo para actualizarlo.",
    runtimeDamaged: "El entorno administrado está dañado",
    runtimeUnknown: "Estado del entorno administrado no disponible.",
    runtimeConsent: (count: number) =>
      `Se descargarán ${count} paquetes (ASE, NumPy, SciPy y sus dependencias, unos 70 MB) desde PyPI. Cada archivo se comprueba contra una huella SHA-256 fijada en la aplicación; no se instala nada fuera de la carpeta de datos de Averyn. Requiere conexión a Internet. A continuación elegirá su Python 3.12.`,
    runtimeCreate: "Crear entorno administrado…",
    runtimeRepair: "Reparar entorno administrado…",
    runtimeRemove: "Quitar entorno administrado",
    runtimeRemoveAsk: "¿Quitar el entorno administrado? Sólo se elimina esa carpeta; sus proyectos y datos no se tocan.",
    runtimeRemoveYes: "Sí, quitar",
    runtimeContinue: "Continuar y elegir Python",
    runtimeWorking: "Instalando… puede tardar varios minutos.",
    runtimeDone: "Entorno creado y verificado. Confírmelo en el paso 2 para usarlo.",
    runtimeNotVerified: "El entorno se creó pero no superó la verificación",
    runtimeFailed: "No se pudo crear el entorno",
    // Plain-language causes the backend names with `kind`; any other failure shows the backend reason as is.
    runtimeKinds: {
      network: "No se pudo llegar al índice de paquetes. Comprueba la conexión de red (y el proxy) y vuelve a intentarlo o repara.",
      permission: "Windows denegó el acceso a un archivo. Cierra los programas que puedan estar usando la carpeta del entorno (antivirus, consolas de Python) y reintenta.",
      disk_space: "No hay espacio libre suficiente en el disco para los paquetes. Libera espacio y reintenta.",
      hash_mismatch: "Un archivo descargado no coincide con la huella revisada, así que no se instaló nada. Reintenta; si se repite, la fuente de descarga o tu red pueden estar alterando archivos.",
      not_found: "Falta un paquete compilado necesario para este Python. El entorno administrado necesita CPython 3.12 de 64 bits en Windows.",
      unknown: "La instalación de paquetes falló.",
    } as Record<string, string>,
    runtimeRemoved: "Entorno administrado eliminado.",
    resetDone: "Configuración restablecida. Reinicie Desktop para aplicar el cambio.",
  },
  en: {
    title: "Scientific engine: configuration",
    lead: "The Python interpreter is chosen explicitly. Study queries and exports work without the engine; only calculations and EOS fits need it.",
    desktopOnly: "Requires the desktop application.",
    activeTitle: "1. Active interpreter (in use now)",
    none: "None. Study queries and exports remain available.",
    source: "Effective source",
    sourceEnv: "Environment variable AVERYN_PYTHON_EXECUTABLE (takes precedence over the file)",
    sourceFile: "Saved configuration file",
    sourceNone: "No configuration",
    envOverride: "The environment variable takes precedence: the saved file is not used while it is set.",
    pendingTitle: "2. Pending selection (not active)",
    pendingNone: "No pending selection.",
    pendingUnverified: "Selected, not run yet. Desktop must run it to check its version before it can be used.",
    consentText: (file: string) =>
      `The selected Python (${file}) will be run to check its version and whether ASE is available. An interpreter is executable code: confirm only if you recognise this file as yours.`,
    consentVerify: "Verify and run this Python",
    consentCancel: "Cancel selection",
    pendingVerified: "Verified. Not active yet: confirm to save it.",
    pythonVersion: "Python version",
    aseVersion: "ASE version",
    notReported: "not checked",
    savedTitle: "3. Saved configuration (applied on restart)",
    savedNone: "No saved configuration.",
    savedBad: "There is a saved configuration that is no longer valid:",
    savedReady: "Saved. Restart Desktop to use it.",
    savedApplied: "Applied: it is the active engine.",
    restart: "Restart required: the saved configuration is not active yet. Until you restart, the active engine is the previous one.",
    select: "Select interpreter…",
    confirm: "Confirm and save",
    discard: "Discard selection",
    reset: "Reset configuration",
    resetAsk: "Reset? The saved configuration is removed. The interpreter and the environment variable are not modified.",
    resetYes: "Yes, reset",
    resetNo: "Cancel",
    refresh: "Refresh status",
    verifyActive: "Verify active engine",
    python: "Python",
    ase: "ASE",
    gpaw: "GPAW",
    wsl: "WSL",
    available: "available",
    unavailable: "unavailable",
    notChecked: "not verified",
    capabilities: "Verified capabilities",
    capStudies: "Study and figure viewing",
    capExports: "Exports",
    capEos: "Synthetic EOS fit (ASE)",
    capDft: "DFT calculations (GPAW)",
    yes: "Yes",
    no: "No",
    notVerified: "Not verified in this panel",
    cancelled: "Selection cancelled. No interpreter was run.",
    rejected: "File not accepted",
    failed: "Verification failed",
    saved2: "Configuration saved. Restart Desktop to apply it.",
    runtimeTitle: "Managed scientific environment (optional)",
    runtimeLead: "Averyn can create an isolated environment in its own data folder without changing the Python you already have. It needs a 64-bit Python 3.12 that you choose.",
    runtimeAbsent: "No managed environment.",
    runtimeReady: "Managed environment ready",
    runtimeOutdated: "The managed environment was built from an older package list. Repair it to update it.",
    runtimeDamaged: "The managed environment is damaged",
    runtimeUnknown: "Managed environment status unavailable.",
    runtimeConsent: (count: number) =>
      `${count} packages (ASE, NumPy, SciPy and their dependencies, about 70 MB) will be downloaded from PyPI. Every file is checked against a SHA-256 hash pinned in the application; nothing is installed outside the Averyn data folder. An Internet connection is required. You will then choose your Python 3.12.`,
    runtimeCreate: "Create managed environment…",
    runtimeRepair: "Repair managed environment…",
    runtimeRemove: "Remove managed environment",
    runtimeRemoveAsk: "Remove the managed environment? Only that folder is deleted; your projects and data are not touched.",
    runtimeRemoveYes: "Yes, remove",
    runtimeContinue: "Continue and choose Python",
    runtimeWorking: "Installing… this can take several minutes.",
    runtimeDone: "Environment created and verified. Confirm it in step 2 to use it.",
    runtimeNotVerified: "The environment was created but did not pass verification",
    runtimeFailed: "The environment could not be created",
    runtimeKinds: {} as Record<string, string>,
    runtimeRemoved: "Managed environment removed.",
    resetDone: "Configuration reset. Restart Desktop to apply the change.",
  },
} as const;

type Props = { language: Language; desktop: boolean };

type ActiveProbe = { ok: boolean; python?: string; ase?: string; reason?: string };

export function EngineSettingsPanel({ language, desktop }: Props) {
  const t = copy[language];
  const [status, setStatus] = useState<EngineConfigStatus | null>(null);
  const [probe, setProbe] = useState<ActiveProbe | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [askReset, setAskReset] = useState(false);
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [askRuntime, setAskRuntime] = useState<"create" | "repair" | "remove" | null>(null);

  const refresh = useCallback(async () => {
    if (!desktop) return;
    try {
      setStatus(await getEngineConfigStatus());
      setRuntime(await getRuntimeStatus());
    } catch (error) {
      setMessage(errorMessage(error, String(error)));
    }
  }, [desktop]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const verifyActive = async () => {
    setBusy(true);
    try {
      const envelope = (await detectLocalEngine()) as unknown as { result?: { software?: Record<string, unknown> } };
      const software = envelope.result?.software ?? {};
      setProbe({ ok: true, python: String(software.python_version ?? ""), ase: String(software.ase_version ?? "") });
    } catch (error) {
      setProbe({ ok: false, reason: errorMessage(error, String(error)) });
    } finally {
      setBusy(false);
    }
  };

  // Step 1: the native dialog. Choosing a file does not run it.
  const select = async () => {
    setBusy(true);
    setMessage("");
    try {
      const outcome = await selectEngineInterpreter();
      if (outcome.status === "cancelled") setMessage(t.cancelled);
      if (outcome.status === "rejected") setMessage(`${t.rejected}: ${outcome.reason ?? ""}`);
      await refresh();
    } catch (error) {
      setMessage(errorMessage(error, t.failed));
    } finally {
      setBusy(false);
    }
  };

  // Step 2: only after the consent text was shown and accepted by the button.
  const verifyPending = async () => {
    setBusy(true);
    setMessage("");
    try {
      const outcome = await verifyPendingInterpreter();
      if (outcome.status === "failed") setMessage(`${t.failed}: ${outcome.verification.reason ?? ""}`);
      await refresh();
    } catch (error) {
      setMessage(errorMessage(error, t.failed));
    } finally {
      setBusy(false);
    }
  };

  // Step 3: save. The interpreter is not run again.
  const confirm = async () => {
    setBusy(true);
    try {
      const result = await confirmEngineInterpreter();
      setMessage(result.restart_required ? t.saved2 : "");
      await refresh();
    } catch (error) {
      setMessage(errorMessage(error, t.failed));
    } finally {
      setBusy(false);
    }
  };

  const discard = async () => {
    setBusy(true);
    try {
      await discardEngineInterpreter();
      setMessage(t.cancelled);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    setBusy(true);
    setAskReset(false);
    try {
      await resetEngineInterpreter();
      setMessage(t.resetDone);
      await refresh();
    } catch (error) {
      setMessage(errorMessage(error, t.failed));
    } finally {
      setBusy(false);
    }
  };

  const buildRuntime = async (repair: boolean) => {
    setAskRuntime(null);
    setBusy(true);
    setMessage(t.runtimeWorking);
    try {
      const outcome = await createManagedRuntime(repair);
      if (outcome.status === "cancelled") setMessage(t.cancelled);
      else if (outcome.status === "failed") setMessage(`${t.runtimeFailed}: ${(outcome.kind && t.runtimeKinds[outcome.kind]) || outcome.reason}`);
      else if (outcome.status === "built_but_not_verified") setMessage(`${t.runtimeNotVerified}: ${outcome.verification.reason ?? ""}`);
      else setMessage(t.runtimeDone);
      await refresh();
    } catch (error) {
      setMessage(errorMessage(error, t.runtimeFailed));
    } finally {
      setBusy(false);
    }
  };

  const dropRuntime = async () => {
    setAskRuntime(null);
    setBusy(true);
    try {
      await removeManagedRuntime();
      setMessage(t.runtimeRemoved);
      await refresh();
    } catch (error) {
      setMessage(errorMessage(error, t.runtimeFailed));
    } finally {
      setBusy(false);
    }
  };

  if (!desktop) {
    return (
      <section className="engine-settings" aria-label={t.title}>
        <h3>{t.title}</h3>
        <p>{t.desktopOnly}</p>
      </section>
    );
  }

  const active = status?.active;
  const pending = status?.pending ?? null;
  const sourceLabel = active?.source === "environment" ? t.sourceEnv : active?.source === "config_file" ? t.sourceFile : t.sourceNone;
  const easeReady = !!active?.configured && probe?.ok === true && !!probe.ase;
  const pendingNeedsConsent = pending !== null && !pending.verified;
  const pendingVerified = pending !== null && pending.verified;

  return (
    <section className="engine-settings" aria-label={t.title}>
      <h3>{t.title}</h3>
      <p>{t.lead}</p>

      <h4>{t.activeTitle}</h4>
      <dl className="engine-settings-facts">
        <dt>{t.activeTitle}</dt>
        <dd>{active?.configured ? (active.interpreter_file ?? "") : t.none}</dd>
        <dt>{t.source}</dt>
        <dd>{sourceLabel}</dd>
        <dt>{t.python}</dt>
        <dd>{probe?.ok ? probe.python || "—" : t.notChecked}</dd>
        <dt>{t.ase}</dt>
        <dd>
          {probe?.ok && probe.ase
            ? `${probe.ase} (${t.available})`
            : probe && !probe.ok
              ? `${t.unavailable}: ${probe.reason ?? ""}`
              : t.notChecked}
        </dd>
      </dl>
      {status?.environment_override && <p role="note">{t.envOverride}</p>}
      <div className="engine-settings-actions">
        <button className="button button-secondary" type="button" disabled={busy || !active?.configured} onClick={verifyActive}>
          {t.verifyActive}
        </button>
      </div>

      <h4>{t.pendingTitle}</h4>
      {!pending && <p>{t.pendingNone}</p>}
      {pendingNeedsConsent && pending && (
        <div role="alert" className="engine-settings-consent">
          <p>{t.consentText(pending.interpreter_file ?? "")}</p>
          <p>{t.pendingUnverified}</p>
          <div className="engine-settings-actions">
            <button className="button button-secondary" type="button" disabled={busy} onClick={verifyPending}>
              {t.consentVerify}
            </button>
            <button className="button button-secondary" type="button" disabled={busy} onClick={discard}>
              {t.consentCancel}
            </button>
          </div>
        </div>
      )}
      {pendingVerified && pending && (
        <div role="status" className="engine-settings-pending">
          <p>
            {pending.interpreter_file ?? ""} · {t.pendingVerified}
          </p>
          <dl className="engine-settings-facts">
            <dt>{t.pythonVersion}</dt>
            <dd>{pending.python_version ?? t.notReported}</dd>
            <dt>{t.aseVersion}</dt>
            <dd>{pending.ase_version ? `${pending.ase_version} (${t.available})` : t.notReported}</dd>
          </dl>
          <div className="engine-settings-actions">
            <button className="button button-secondary" type="button" disabled={busy} onClick={confirm}>
              {t.confirm}
            </button>
            <button className="button button-secondary" type="button" disabled={busy} onClick={discard}>
              {t.discard}
            </button>
          </div>
        </div>
      )}

      <h4>{t.savedTitle}</h4>
      <p>
        {!status?.saved.present
          ? t.savedNone
          : status.saved.usable
            ? `${status.saved.interpreter_file ?? ""} · ${status.restart_required ? t.savedReady : t.savedApplied}`
            : `${t.savedBad} ${status.saved.reason}`}
      </p>
      {status?.restart_required && <p role="status">{t.restart}</p>}

      {message && <p role="status">{localizeEngineError(message, language)}</p>}

      <h4>{t.runtimeTitle}</h4>
      <p>{t.runtimeLead}</p>
      <p role="status">
        {runtime?.state === "ready"
          ? `${t.runtimeReady} · Python ${runtime.python_version ?? "?"}`
          : runtime?.state === "outdated"
            ? t.runtimeOutdated
            : runtime?.state === "damaged"
              ? `${t.runtimeDamaged}: ${runtime.reason}`
              : runtime?.state === "absent"
                ? t.runtimeAbsent
                : t.runtimeUnknown}
      </p>
      <div className="engine-settings-actions">
        {runtime?.state === "absent" && (
          <button className="button button-secondary" type="button" disabled={busy} onClick={() => setAskRuntime("create")}>
            {t.runtimeCreate}
          </button>
        )}
        {(runtime?.state === "outdated" || runtime?.state === "damaged") && (
          <button className="button button-secondary" type="button" disabled={busy} onClick={() => setAskRuntime("repair")}>
            {t.runtimeRepair}
          </button>
        )}
        {runtime && runtime.state !== "absent" && runtime.state !== "unknown" && (
          <button className="button button-secondary" type="button" disabled={busy} onClick={() => setAskRuntime("remove")}>
            {t.runtimeRemove}
          </button>
        )}
      </div>
      {(askRuntime === "create" || askRuntime === "repair") && (
        <div role="alert" className="engine-settings-consent">
          <p>{t.runtimeConsent(runtime?.packages.length ?? 0)}</p>
          <div className="engine-settings-actions">
            <button className="button button-secondary" type="button" disabled={busy} onClick={() => void buildRuntime(askRuntime === "repair")}>
              {t.runtimeContinue}
            </button>
            <button className="button button-secondary" type="button" disabled={busy} onClick={() => setAskRuntime(null)}>
              {t.resetNo}
            </button>
          </div>
        </div>
      )}
      {askRuntime === "remove" && (
        <div role="alert" className="engine-settings-consent">
          <p>{t.runtimeRemoveAsk}</p>
          <div className="engine-settings-actions">
            <button className="button button-secondary" type="button" disabled={busy} onClick={() => void dropRuntime()}>
              {t.runtimeRemoveYes}
            </button>
            <button className="button button-secondary" type="button" disabled={busy} onClick={() => setAskRuntime(null)}>
              {t.resetNo}
            </button>
          </div>
        </div>
      )}


      <h4>{t.capabilities}</h4>
      <ul className="engine-preflight">
        <li>
          {t.capStudies}: {t.yes}
        </li>
        <li>
          {t.capExports}: {t.yes}
        </li>
        <li>
          {t.capEos}: {easeReady ? t.yes : t.no}
        </li>
        <li>
          {t.capDft}: {t.no} ({t.notChecked})
        </li>
        <li>
          {t.gpaw}: {t.notChecked}
        </li>
        <li>
          {t.wsl}: {t.notVerified}
        </li>
      </ul>

      <div className="engine-settings-actions">
        <button className="button button-secondary" type="button" disabled={busy} onClick={select}>
          {t.select}
        </button>
        <button className="button button-secondary" type="button" disabled={busy} onClick={() => setAskReset(true)}>
          {t.reset}
        </button>
        <button className="button button-secondary" type="button" disabled={busy} onClick={() => void refresh()}>
          {t.refresh}
        </button>
      </div>
      {askReset && (
        <div role="alert" className="engine-settings-consent">
          <p>{t.resetAsk}</p>
          <div className="engine-settings-actions">
            <button className="button button-secondary" type="button" disabled={busy} onClick={reset}>
              {t.resetYes}
            </button>
            <button className="button button-secondary" type="button" disabled={busy} onClick={() => setAskReset(false)}>
              {t.resetNo}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
