//! Averyn's own message when the Microsoft WebView2 Runtime is missing.
//!
//! Without the runtime the window cannot be created and the platform would show a generic native error. This check runs
//! before the window is built. It never installs, downloads or changes anything: it only tells the user what is missing,
//! where the official installer is, and that their projects are untouched.

/// The text shown when WebView2 is not available. Pure, so it can be tested without a window.
pub fn missing_runtime_message(detail: &str) -> (String, String) {
    let title = "Averyn Lattice no puede iniciar / cannot start".to_string();
    let body = format!(
        "Averyn Lattice necesita el componente Microsoft Edge WebView2 Runtime y no se encontró en este equipo.\n\n\
         Instálalo desde la página oficial de Microsoft (busca \"WebView2 Runtime\" en developer.microsoft.com) y vuelve a abrir Averyn Lattice. \
         El instalador de Averyn Lattice lo instala por ti si hay conexión.\n\n\
         Tus proyectos y datos no se han modificado.\n\n\
         ---\n\n\
         Averyn Lattice needs the Microsoft Edge WebView2 Runtime and it was not found on this computer.\n\n\
         Install it from Microsoft's official page (search for \"WebView2 Runtime\" on developer.microsoft.com) and open Averyn Lattice again. \
         The Averyn Lattice installer installs it for you when a connection is available.\n\n\
         Your projects and data have not been changed.\n\n\
         Detail: {detail}"
    );
    (title, body)
}

/// Returns true when the application may continue. On Windows with no usable WebView2 it shows the message and returns false.
pub fn runtime_available() -> bool {
    match tauri::webview_version() {
        Ok(_) => true,
        Err(error) => {
            let (title, body) = missing_runtime_message(&error.to_string());
            show_error(&title, &body);
            false
        }
    }
}

#[cfg(windows)]
pub(crate) fn show_error(title: &str, body: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};
    let wide = |text: &str| {
        text.encode_utf16()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>()
    };
    let (title, body) = (wide(title), wide(body));
    // SAFETY: both buffers are NUL-terminated UTF-16 that outlive the call; a null owner window is allowed.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            body.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
}

#[cfg(not(windows))]
pub(crate) fn show_error(title: &str, body: &str) {
    eprintln!("{title}\n{body}");
}

#[cfg(test)]
mod tests {
    use super::missing_runtime_message;

    #[test]
    fn the_message_is_bilingual_names_the_component_and_promises_no_data_change() {
        let (title, body) = missing_runtime_message("not found");
        assert!(title.contains("Averyn Lattice"));
        assert!(body.contains("WebView2 Runtime"));
        assert!(body.contains("Tus proyectos y datos no se han modificado"));
        assert!(body.contains("Your projects and data have not been changed"));
        assert!(body.contains("Detail: not found"));
    }

    #[test]
    fn the_message_does_not_ask_for_python_or_a_path_variable() {
        let (_, body) = missing_runtime_message("x");
        assert!(!body.to_lowercase().contains("python"));
        assert!(!body.contains("PATH"));
    }
}
