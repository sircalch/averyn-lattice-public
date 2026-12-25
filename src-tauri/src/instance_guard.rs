//! One running Averyn per data folder.
//!
//! Two instances writing the same stores, configuration and run index can overwrite each other's work (a project save is
//! "last writer wins"). The guard is a named Windows mutex derived from the data folder, so two applications that would share
//! the same data cannot both run, while an isolated test folder or a different user (a different folder) is unaffected.
//! It is released by the operating system when the process ends, however it ends; it creates no file and changes no data.

use sha2::{Digest, Sha256};
use std::path::Path;

/// The mutex name for a data folder. Case-insensitive on the path, as Windows paths are. Pure, so it is testable anywhere.
pub fn mutex_name(data_root: &Path) -> String {
    let canonical = data_root
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    let digest = Sha256::digest(canonical.as_bytes());
    let hex: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("Local\\AverynLattice-{hex}")
}

/// Held for the life of the process. Dropping it releases the guard.
pub struct InstanceGuard {
    #[cfg(windows)]
    handle: windows_sys::Win32::Foundation::HANDLE,
}

// SAFETY: the handle is only closed in `drop`; a mutex handle may be closed from any thread.
#[cfg(windows)]
unsafe impl Send for InstanceGuard {}
#[cfg(windows)]
unsafe impl Sync for InstanceGuard {}

#[cfg(windows)]
impl Drop for InstanceGuard {
    fn drop(&mut self) {
        // SAFETY: `handle` came from CreateMutexW and is closed exactly once here.
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.handle);
        }
    }
}

/// `Ok(guard)` when this is the only instance for the folder; `Err(())` when another one already holds it.
/// A failure of the operating-system call itself is not treated as "already running": the application then starts, as it did before.
#[cfg(windows)]
pub fn acquire(data_root: &Path) -> Result<InstanceGuard, ()> {
    use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError};
    use windows_sys::Win32::System::Threading::CreateMutexW;
    let name: Vec<u16> = mutex_name(data_root)
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: `name` is NUL-terminated UTF-16 that outlives the call; a null security descriptor means the default one.
    let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    // SAFETY: reads the calling thread's last error, set by the call above.
    let last_error = unsafe { GetLastError() };
    if classify(handle.is_null(), last_error == ERROR_ALREADY_EXISTS) == Acquired::AlreadyRunning {
        // SAFETY: the handle is valid and not kept.
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(handle);
        }
        return Err(());
    }
    Ok(InstanceGuard { handle })
}

#[derive(Debug, PartialEq, Eq)]
enum Acquired {
    First,
    AlreadyRunning,
    /// The call itself failed (no handle). That is not evidence of another instance: the application starts, as it did before.
    CallFailed,
}

/// Pure decision over the two facts the operating system gives: did the call return no handle, and was the error "already exists".
fn classify(no_handle: bool, already_exists: bool) -> Acquired {
    if no_handle {
        Acquired::CallFailed
    } else if already_exists {
        Acquired::AlreadyRunning
    } else {
        Acquired::First
    }
}

#[cfg(not(windows))]
pub fn acquire(_data_root: &Path) -> Result<InstanceGuard, ()> {
    Ok(InstanceGuard {})
}

/// The text shown to the user when a second instance is refused. Bilingual, and it says nothing was changed.
pub fn already_running_message() -> (String, String) {
    (
        "Averyn Lattice ya está abierto / is already open".to_string(),
        "Averyn Lattice ya se está ejecutando con estos mismos datos. Cambia a la ventana abierta; no se abrirá una segunda copia \
         para que dos instancias no se pisen al guardar. Tus datos no se han modificado.\n\n\
         ---\n\n\
         Averyn Lattice is already running with this same data. Switch to the open window; a second copy is not opened so that \
         two instances cannot overwrite each other when saving. Your data has not been changed."
            .to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn the_name_is_stable_case_insensitive_and_separator_insensitive() {
        let a = mutex_name(&PathBuf::from("C:\\Users\\Ana\\AppData\\Roaming\\app"));
        assert_eq!(
            a,
            mutex_name(&PathBuf::from("c:/users/ana/appdata/roaming/APP/"))
        );
        assert_ne!(
            a,
            mutex_name(&PathBuf::from("C:\\Users\\Ben\\AppData\\Roaming\\app"))
        );
        assert!(
            a.starts_with("Local\\AverynLattice-") && a.len() == "Local\\AverynLattice-".len() + 16
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_second_instance_for_the_same_folder_is_refused_until_the_first_ends() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = PathBuf::from(format!("C:\\averyn-guard-test-{stamp}"));
        let first = acquire(&root).expect("the first instance starts");
        assert!(
            acquire(&root).is_err(),
            "the same folder must be refused while the first is alive"
        );
        let other = acquire(&PathBuf::from(format!(
            "C:\\averyn-guard-test-other-{stamp}"
        )))
        .expect("a different folder is independent");
        drop(other);
        drop(first);
        let again = acquire(&root).expect("released when the first ends");
        drop(again);
    }

    #[test]
    fn a_failed_call_is_never_taken_for_a_second_instance() {
        assert_eq!(
            classify(true, true),
            Acquired::CallFailed,
            "even with a stale 'already exists' error"
        );
        assert_eq!(classify(true, false), Acquired::CallFailed);
        assert_eq!(classify(false, true), Acquired::AlreadyRunning);
        assert_eq!(classify(false, false), Acquired::First);
    }

    #[test]
    fn the_refusal_message_is_bilingual_and_promises_no_data_change() {
        let (title, body) = already_running_message();
        assert!(title.contains("ya está abierto") && title.contains("already open"));
        assert!(body.contains("no se han modificado") && body.contains("has not been changed"));
    }
}
