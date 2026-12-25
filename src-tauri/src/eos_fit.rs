//! Desktop contract for the EOS engine. A fit is always computed now by the existing Python/ASE engine
//! (scripts/experimental/engine_host.py, operation experimental.eos_fit), through the same supervised JSON process boundary
//! and timeout as the other engine operations. Nothing previously computed is returned as a new fit.
//!
//! Desktop validates the shape of the request; the engine validates the physics (ranges, distinct volumes, models).
//! Without an explicitly configured interpreter the operation refuses: it never falls back to a `python` found on PATH.

use crate::engine::{EngineManager, script_path, valid_run_id};
use serde_json::{Value, json};
use std::time::Duration;
use tauri::{AppHandle, State};

const PROTOCOL: &str = "averyn.engine-host/1";
const MODELS: [&str; 3] = ["birchmurnaghan", "murnaghan", "vinet"];
const ORIGINS: [&str; 3] = ["synthetic", "dft", "imported"];
const MIN_POINTS: usize = 5;
const MAX_POINTS: usize = 41;
const TIMEOUT: Duration = Duration::from_secs(60);

/// Checks the shape of a fit request before anything is started. Physical checks are done by the engine.
pub(crate) fn validate_fit_input(
    run_id: &str,
    model: &str,
    volumes: &[f64],
    energies: &[f64],
    data_origin: &str,
) -> Result<(), String> {
    if !valid_run_id(run_id) {
        return Err("Invalid engine run identifier.".into());
    }
    if !MODELS.contains(&model) {
        return Err("The EOS model must be birchmurnaghan, murnaghan or vinet.".into());
    }
    if !ORIGINS.contains(&data_origin) {
        return Err("The EOS data origin must be synthetic, dft or imported.".into());
    }
    if volumes.len() != energies.len() {
        return Err("Volumes and energies must have the same number of points.".into());
    }
    if !(MIN_POINTS..=MAX_POINTS).contains(&volumes.len()) {
        return Err(format!(
            "An EOS fit needs {MIN_POINTS} to {MAX_POINTS} points."
        ));
    }
    if volumes
        .iter()
        .chain(energies.iter())
        .any(|value| !value.is_finite())
    {
        return Err("Every volume and energy must be a finite number.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn run_eos_fit(
    app: AppHandle,
    manager: State<'_, EngineManager>,
    run_id: String,
    model: String,
    volumes_ang3_per_atom: Vec<f64>,
    energies_ev_per_atom: Vec<f64>,
    data_origin: String,
) -> Result<Value, String> {
    validate_fit_input(
        &run_id,
        &model,
        &volumes_ang3_per_atom,
        &energies_ev_per_atom,
        &data_origin,
    )?;
    if !manager.inner().has_configured_python() {
        return Err(
            "The EOS fit needs a configured Python environment with ASE (AVERYN_PYTHON_EXECUTABLE). Nothing was calculated, \
             and no earlier result is shown as a new fit."
                .into(),
        );
    }
    let path = script_path(&app)?;
    let request = json!({
        "protocol": PROTOCOL,
        "request_id": run_id,
        "operation": "experimental.eos_fit",
        "parameters": {
            "model": model,
            "volumes_ang3_per_atom": volumes_ang3_per_atom,
            "energies_ev_per_atom": energies_ev_per_atom,
            "data_origin": data_origin
        }
    });
    // A short operation: it does not take the engine's single active-run slot, so a pilot run in progress cannot block it.
    let manager = manager.inner().clone();
    let response =
        tauri::async_runtime::spawn_blocking(move || manager.execute_short(path, request, TIMEOUT))
            .await
            .map_err(|_| "EOS fit task stopped unexpectedly.".to_string())??;
    // The engine returns the envelope {protocol, request_id, status, result}; the desktop receives the fit itself.
    response
        .get("result")
        .filter(|value| value.is_object())
        .cloned()
        .ok_or_else(|| "The EOS engine returned no fit result.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn series(n: usize) -> (Vec<f64>, Vec<f64>) {
        (
            (0..n).map(|i| 16.0 + i as f64 * 0.2).collect(),
            vec![-3.7; n],
        )
    }

    #[test]
    fn a_well_formed_request_passes_the_shape_checks() {
        let (v, e) = series(7);
        assert!(validate_fit_input("eos-1", "vinet", &v, &e, "synthetic").is_ok());
    }

    #[test]
    fn each_model_is_accepted_and_others_are_refused() {
        let (v, e) = series(5);
        for model in ["birchmurnaghan", "murnaghan", "vinet"] {
            assert!(
                validate_fit_input("eos-1", model, &v, &e, "dft").is_ok(),
                "{model}"
            );
        }
        assert!(validate_fit_input("eos-1", "polynomial", &v, &e, "dft").is_err());
    }

    #[test]
    fn unknown_origins_and_unsafe_run_identifiers_are_refused() {
        let (v, e) = series(5);
        assert!(validate_fit_input("eos-1", "vinet", &v, &e, "guessed").is_err());
        assert!(validate_fit_input("../escape", "vinet", &v, &e, "dft").is_err());
    }

    #[test]
    fn mismatched_or_out_of_range_lengths_are_refused() {
        let (v, e) = series(7);
        assert!(validate_fit_input("eos-1", "vinet", &v, &e[..6], "dft").is_err());
        let (v4, e4) = series(4);
        assert!(validate_fit_input("eos-1", "vinet", &v4, &e4, "dft").is_err());
        let (v42, e42) = series(42);
        assert!(validate_fit_input("eos-1", "vinet", &v42, &e42, "dft").is_err());
    }

    #[test]
    fn non_finite_values_are_refused() {
        let (mut v, e) = series(5);
        v[2] = f64::NAN;
        assert!(validate_fit_input("eos-1", "vinet", &v, &e, "dft").is_err());
        let (v2, mut e2) = series(5);
        e2[0] = f64::INFINITY;
        assert!(validate_fit_input("eos-1", "vinet", &v2, &e2, "dft").is_err());
    }
}
