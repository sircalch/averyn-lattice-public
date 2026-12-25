use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tauri::{AppHandle, State};

const MAX_RUN_BYTES: usize = 256 * 1024;
const MAX_SAVED_RUNS: usize = 500;
const RUN_SCHEMA: &str = "averyn.materials-engine-run/1";
const STRUCTURE_RUN_SCHEMA: &str = "averyn.materials-engine-run/2";
const RELAX_RUN_SCHEMA: &str = "averyn.materials-engine-run/3";
const EOS_RUN_SCHEMA: &str = "averyn.materials-engine-run/4";
const OPTIMIZE_RUN_SCHEMA: &str = "averyn.materials-engine-run/5";

/// Flattens nested JSON number arrays; `None` if any leaf is not a finite number.
fn flat_finite_numbers(value: &Value) -> Option<Vec<f64>> {
    match value {
        Value::Number(number) => number.as_f64().filter(|v| v.is_finite()).map(|v| vec![v]),
        Value::Array(items) => {
            let mut out = Vec::new();
            for item in items {
                out.extend(flat_finite_numbers(item)?);
            }
            Some(out)
        }
        _ => None,
    }
}

fn max_abs_difference(left: &Value, right: &Value) -> Option<f64> {
    let (left, right) = (flat_finite_numbers(left)?, flat_finite_numbers(right)?);
    if left.len() != right.len() {
        return None;
    }
    Some(
        left.iter()
            .zip(&right)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f64, f64::max),
    )
}

fn validate_structure_optimize_run(run: &Value) -> Result<&str, String> {
    const OUT_OF_CONTRACT: &str = "Saved optimization request is outside the supported contract.";
    let run_id = run
        .get("run_id")
        .and_then(Value::as_str)
        .filter(|id| crate::run_id::valid_run_id(id))
        .ok_or("Saved run has an invalid identifier.")?;
    for field in ["started_at_utc", "finished_at_utc"] {
        if !run
            .get(field)
            .and_then(Value::as_str)
            .is_some_and(is_utc_timestamp)
        {
            return Err("Saved run has invalid timestamps.".into());
        }
    }
    let request = run.get("request").ok_or("Saved run has no request.")?;
    let mode = request.get("mode").and_then(Value::as_str).unwrap_or("");
    let optimizer = request
        .get("optimizer")
        .and_then(Value::as_str)
        .unwrap_or("");
    let (Some(fmax), Some(max_steps), Some(max_step)) = (
        request.get("fmax_ev_per_angstrom").and_then(Value::as_f64),
        request.get("max_steps").and_then(Value::as_u64),
        request.get("max_step_angstrom").and_then(Value::as_f64),
    ) else {
        return Err(OUT_OF_CONTRACT.into());
    };
    if request.get("operation").and_then(Value::as_str)
        != Some("experimental.emt_structure_optimize")
        || !request.get("structure").is_some_and(Value::is_object)
        || !matches!(mode, "positions" | "cell" | "joint")
        || !matches!(optimizer, "FIRE" | "BFGS")
        || !(fmax.is_finite() && (0.001..=1.0).contains(&fmax))
        || !(1..=100).contains(&max_steps)
        || !(max_step.is_finite() && (0.001..=0.2).contains(&max_step))
    {
        return Err(OUT_OF_CONTRACT.into());
    }

    let response = run
        .get("engine_response")
        .ok_or("Saved run has no engine response.")?;
    let engine_result = response
        .get("result")
        .ok_or("Saved run response has no result payload.")?;
    let input = engine_result
        .get("input")
        .ok_or("Saved run response has no input metadata.")?;
    let calculated = engine_result
        .get("result")
        .ok_or("Saved run response has no calculated values.")?;
    let converged = calculated
        .get("converged")
        .and_then(Value::as_bool)
        .ok_or("Saved optimization response has no convergence flag.")?;
    let stopped = calculated
        .get("stopped_reason")
        .and_then(Value::as_str)
        .unwrap_or("");
    let steps = calculated
        .get("steps")
        .and_then(Value::as_u64)
        .unwrap_or(u64::MAX);
    let trace_length = calculated
        .get("trace")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(usize::MAX);
    let final_force = calculated
        .get("final_max_generalized_force")
        .and_then(Value::as_f64)
        .unwrap_or(f64::NAN);
    let expected_stop = if converged {
        "fmax_reached"
    } else {
        "max_steps_reached"
    };
    let stress_ok = calculated
        .get("final_stress")
        .and_then(|stress| stress.get("stress_voigt_gpa"))
        .and_then(Value::as_array)
        .is_some_and(|values| values.len() == 6);
    if response.get("protocol").and_then(Value::as_str) != Some("averyn.engine-host/1")
        || response.get("request_id").and_then(Value::as_str) != Some(run_id)
        || response.get("status").and_then(Value::as_str) != Some("ok")
        || engine_result.get("schema").and_then(Value::as_str)
            != Some("averyn.engine-structure-optimize-result/1")
        || input.get("mode").and_then(Value::as_str) != Some(mode)
        || input.get("optimizer").and_then(Value::as_str) != Some(optimizer)
        || input.get("max_steps").and_then(Value::as_u64) != Some(max_steps)
        || input.get("fmax_ev_per_angstrom").and_then(Value::as_f64) != Some(fmax)
        // A run is only convergent when ASE reports the force threshold; step limits never are.
        || stopped != expected_stop
        || steps > max_steps
        || trace_length as u64 > steps.saturating_add(2)
        || !calculated
            .get("final_potential_energy_ev")
            .and_then(Value::as_f64)
            .is_some_and(f64::is_finite)
        || !stress_ok
        || (converged && !(final_force.is_finite() && final_force <= fmax + 1e-9))
    {
        return Err("Saved optimization response does not match its request.".into());
    }

    // Constraints must be visible in the stored geometry, not only in the request.
    let initial_cell = calculated
        .get("initial_cell")
        .and_then(|c| c.get("vectors_angstrom"));
    let final_cell = calculated
        .get("final_cell")
        .and_then(|c| c.get("vectors_angstrom"));
    let cell_change = match (initial_cell, final_cell) {
        (Some(a), Some(b)) => max_abs_difference(a, b),
        _ => None,
    };
    let scaled_change = match (
        calculated.get("initial_scaled_positions"),
        calculated.get("final_scaled_positions"),
    ) {
        (Some(a), Some(b)) => max_abs_difference(a, b),
        _ => None,
    };
    match mode {
        "positions" if cell_change.is_none_or(|change| change > 1e-12) => {
            return Err("Saved positional optimization changed its cell.".into());
        }
        "cell" if scaled_change.is_none_or(|change| change > 1e-8) => {
            return Err("Saved cell optimization moved fractional coordinates.".into());
        }
        "joint" if cell_change.is_none() || scaled_change.is_none() => {
            return Err("Saved joint optimization is missing its geometry.".into());
        }
        _ => {}
    }
    Ok(run_id)
}

fn is_utc_timestamp(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 24
        && [4, 7].iter().all(|&index| bytes[index] == b'-')
        && bytes[10] == b'T'
        && [13, 16].iter().all(|&index| bytes[index] == b':')
        && bytes[19] == b'.'
        && bytes[23] == b'Z'
        && bytes.iter().enumerate().all(|(index, byte)| {
            [4, 7, 10, 13, 16, 19, 23].contains(&index) || byte.is_ascii_digit()
        })
}

#[derive(Default)]
pub struct EngineRunStore {
    access: Mutex<()>,
}

impl EngineRunStore {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.access
            .lock()
            .map_err(|_| "Local engine-run history is unavailable.".to_owned())
    }
}

fn app_runs_directory(app: &AppHandle) -> Result<PathBuf, String> {
    crate::data_root::app_data_root(app)
        .map(|path| path.join("engine-runs"))
        .map_err(|_| "Could not locate the local engine-run history folder.".to_owned())
}

fn validate_eos_run(run: &Value) -> Result<&str, String> {
    let run_id = run
        .get("run_id")
        .and_then(Value::as_str)
        .filter(|id| crate::run_id::valid_run_id(id))
        .ok_or("Saved run has an invalid identifier.")?;
    if run.get("schema").and_then(Value::as_str) != Some(RUN_SCHEMA) {
        return Err("Saved run uses an unsupported schema.".into());
    }
    for field in ["started_at_utc", "finished_at_utc"] {
        if !run
            .get(field)
            .and_then(Value::as_str)
            .is_some_and(is_utc_timestamp)
        {
            return Err("Saved run has invalid timestamps.".into());
        }
    }

    let request = run.get("request").ok_or("Saved run has no request.")?;
    if request.get("operation").and_then(Value::as_str) != Some("experimental.emt_fcc_cu_eos")
        || !request
            .get("points")
            .and_then(Value::as_u64)
            .is_some_and(|points| (5..=101).contains(&points))
        || !request
            .get("volume_strain_fraction")
            .and_then(Value::as_f64)
            .is_some_and(|strain| strain.is_finite() && 0.0 < strain && strain <= 0.15)
    {
        return Err("Saved run request is outside the supported pilot contract.".into());
    }

    let response = run
        .get("engine_response")
        .ok_or("Saved run has no engine response.")?;
    let engine_result = response
        .get("result")
        .ok_or("Saved run response has no result payload.")?;
    let engine_input = engine_result
        .get("input")
        .ok_or("Saved run response has no input metadata.")?;
    let engine_output = engine_result
        .get("result")
        .ok_or("Saved run response has no calculated values.")?;
    if response.get("protocol").and_then(Value::as_str) != Some("averyn.engine-host/1")
        || response.get("request_id").and_then(Value::as_str) != Some(run_id)
        || response.get("status").and_then(Value::as_str) != Some("ok")
        || !engine_result.is_object()
        || engine_input.get("volume_points").and_then(Value::as_u64)
            != request.get("points").and_then(Value::as_u64)
        || engine_input
            .get("volume_strain_fraction")
            .and_then(Value::as_f64)
            != request
                .get("volume_strain_fraction")
                .and_then(Value::as_f64)
        || !engine_output
            .get("equilibrium_conventional_lattice_angstrom")
            .and_then(Value::as_f64)
            .is_some_and(|value| value.is_finite() && value > 0.0)
        || !engine_output
            .get("bulk_modulus_gpa")
            .and_then(Value::as_f64)
            .is_some_and(|value| value.is_finite() && value >= 0.0)
    {
        return Err("Saved run response does not match its request.".into());
    }
    Ok(run_id)
}

fn valid_sha256(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn finite_vec3(value: &Value) -> Option<[f64; 3]> {
    let values = value.as_array()?;
    if values.len() != 3 {
        return None;
    }
    let vector = [
        values[0].as_f64()?,
        values[1].as_f64()?,
        values[2].as_f64()?,
    ];
    vector
        .iter()
        .all(|value| value.is_finite())
        .then_some(vector)
}

fn close_enough(left: f64, right: f64) -> bool {
    left.is_finite()
        && right.is_finite()
        && (left - right).abs() <= 1e-10 * left.abs().max(right.abs()).max(1.0)
}

fn force_metrics(forces: &[Value], atom_count: u64) -> Option<(f64, f64)> {
    if forces.len() != atom_count as usize {
        return None;
    }
    let mut identifiers = HashSet::with_capacity(forces.len());
    let mut magnitudes = Vec::with_capacity(forces.len());
    for row in forces {
        let id = row
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty() && id.len() <= 128)?;
        if !identifiers.insert(id) || row.get("element").and_then(Value::as_str) != Some("Cu") {
            return None;
        }
        finite_vec3(row.get("position_angstrom")?)?;
        let force = finite_vec3(row.get("force_ev_per_angstrom")?)?;
        let magnitude = row
            .get("force_magnitude_ev_per_angstrom")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && *value >= 0.0)?;
        let calculated_magnitude = force[0].hypot(force[1]).hypot(force[2]);
        if !close_enough(magnitude, calculated_magnitude) {
            return None;
        }
        magnitudes.push(magnitude);
    }
    if magnitudes.is_empty() {
        return None;
    }
    let maximum = magnitudes.iter().copied().fold(0.0, f64::max);
    let mean = magnitudes.iter().sum::<f64>() / magnitudes.len() as f64;
    Some((maximum, mean))
}

fn force_rows_match_sites(forces: &[Value], sites: &[Value], position_field: &str) -> bool {
    forces.len() == sites.len()
        && forces.iter().zip(sites).all(|(force, site)| {
            force.get("id").and_then(Value::as_str) == site.get("id").and_then(Value::as_str)
                && force.get("element").and_then(Value::as_str)
                    == site.get("element").and_then(Value::as_str)
                && force
                    .get("position_angstrom")
                    .and_then(finite_vec3)
                    .zip(site.get(position_field).and_then(finite_vec3))
                    .is_some_and(|(left, right)| {
                        left.iter()
                            .zip(right)
                            .all(|(left, right)| close_enough(*left, right))
                    })
        })
}

fn positions_match_sites(positions: &[Value], sites: &[Value], position_field: &str) -> bool {
    positions.len() == sites.len()
        && positions.iter().zip(sites).all(|(position, site)| {
            finite_vec3(position)
                .zip(site.get(position_field).and_then(finite_vec3))
                .is_some_and(|(left, right)| {
                    left.iter()
                        .zip(right)
                        .all(|(left, right)| close_enough(*left, right))
                })
        })
}

fn source_hash_matches(request_structure: &Value, result_input: &Value) -> bool {
    let expected = request_structure
        .get("source")
        .and_then(|source| source.get("sha256"))
        .and_then(Value::as_str);
    let actual = result_input
        .get("source")
        .and_then(|source| source.get("sha256"))
        .and_then(Value::as_str);
    expected.zip(actual).is_some_and(|(expected, actual)| {
        expected.eq_ignore_ascii_case(actual) && valid_sha256(&Value::String(actual.to_owned()))
    })
}

fn same_fully_periodic_pbc(request: &Value, response: &Value) -> bool {
    let all_true = |value: &Value| {
        value.as_array().is_some_and(|flags| {
            flags.len() == 3 && flags.iter().all(|flag| flag.as_bool() == Some(true))
        })
    };
    all_true(request) && all_true(response)
}

fn same_cell_vectors(request: &Value, response: &Value) -> bool {
    let (Some(request), Some(response)) = (request.as_array(), response.as_array()) else {
        return false;
    };
    if request.len() != 3 || response.len() != 3 {
        return false;
    }
    request.iter().zip(response).all(|(left, right)| {
        finite_vec3(left)
            .zip(finite_vec3(right))
            .is_some_and(|(left, right)| {
                left.iter()
                    .zip(right)
                    .all(|(left, right)| close_enough(*left, right))
            })
    })
}

fn validate_structure_run(run: &Value) -> Result<&str, String> {
    let run_id = run
        .get("run_id")
        .and_then(Value::as_str)
        .filter(|id| crate::run_id::valid_run_id(id))
        .ok_or("Saved run has an invalid identifier.")?;
    for field in ["started_at_utc", "finished_at_utc"] {
        if !run
            .get(field)
            .and_then(Value::as_str)
            .is_some_and(is_utc_timestamp)
        {
            return Err("Saved run has invalid timestamps.".into());
        }
    }
    let request = run.get("request").ok_or("Saved run has no request.")?;
    if request.get("operation").and_then(Value::as_str) != Some("experimental.emt_structure_static")
        || request
            .get("structure")
            .and_then(Value::as_object)
            .is_none()
    {
        return Err("Saved structure run request is outside the supported pilot contract.".into());
    }
    let response = run
        .get("engine_response")
        .ok_or("Saved run has no engine response.")?;
    let result = response
        .get("result")
        .ok_or("Saved run response has no result payload.")?;
    let input = result
        .get("input")
        .ok_or("Saved run response has no input metadata.")?;
    let calculated = result
        .get("result")
        .ok_or("Saved run response has no calculated values.")?;
    let atom_count = input.get("atom_count").and_then(Value::as_u64);
    let forces = calculated
        .get("forces_ev_per_angstrom")
        .and_then(Value::as_array);
    let source = input.get("source").and_then(Value::as_object);
    let request_structure = request.get("structure");
    let request_sites = request_structure
        .and_then(|structure| structure.get("sites"))
        .and_then(Value::as_array);
    let source_matches = request_structure
        .zip(Some(input))
        .is_some_and(|(structure, input)| source_hash_matches(structure, input));
    let sites_match_count = atom_count
        .zip(request_sites.map(|sites| sites.len() as u64))
        .is_some_and(|(count, site_count)| count == site_count);
    let geometry_matches = forces
        .zip(request_sites)
        .is_some_and(|(forces, sites)| force_rows_match_sites(forces, sites, "position"));
    let force_summaries_match = forces
        .zip(atom_count)
        .and_then(|(forces, count)| force_metrics(forces, count))
        .is_some_and(|(maximum, mean)| {
            calculated
                .get("max_force_ev_per_angstrom")
                .and_then(Value::as_f64)
                .is_some_and(|value| close_enough(value, maximum))
                && calculated
                    .get("mean_force_ev_per_angstrom")
                    .and_then(Value::as_f64)
                    .is_some_and(|value| close_enough(value, mean))
        });
    let energy_per_atom_matches = atom_count.is_some_and(|count| {
        let energy = calculated
            .get("potential_energy_ev")
            .and_then(Value::as_f64);
        let per_atom = calculated
            .get("potential_energy_per_atom_ev")
            .and_then(Value::as_f64);
        energy
            .zip(per_atom)
            .is_some_and(|(energy, per_atom)| close_enough(per_atom, energy / count as f64))
    });
    let units_match = input.get("coordinate_unit").and_then(Value::as_str) == Some("angstrom")
        && input.get("energy_unit").and_then(Value::as_str) == Some("eV")
        && input.get("force_unit").and_then(Value::as_str) == Some("eV/angstrom");
    let cell_vectors = request_structure
        .and_then(|structure| structure.get("cell"))
        .and_then(|cell| cell.get("vectors"));
    let cell_matches = cell_vectors
        .zip(input.get("cell_vectors_angstrom"))
        .is_some_and(|(request_cell, result_cell)| same_cell_vectors(request_cell, result_cell));
    let pbc_matches = request_structure
        .and_then(|structure| structure.get("pbc"))
        .zip(input.get("periodic_boundary_conditions"))
        .is_some_and(|(request_pbc, result_pbc)| same_fully_periodic_pbc(request_pbc, result_pbc));
    if response.get("protocol").and_then(Value::as_str) != Some("averyn.engine-host/1")
        || response.get("request_id").and_then(Value::as_str) != Some(run_id)
        || response.get("status").and_then(Value::as_str) != Some("ok")
        || result.get("schema").and_then(Value::as_str) != Some("averyn.engine-structure-result/1")
        || !atom_count.is_some_and(|count| (1..=256).contains(&count))
        || forces.is_none_or(|values| values.len() != atom_count.unwrap_or_default() as usize)
        || !sites_match_count
        || !source_matches
        || !geometry_matches
        || !force_summaries_match
        || !energy_per_atom_matches
        || !units_match
        || !cell_matches
        || !pbc_matches
        || !source.is_some_and(|source| valid_sha256(&source["sha256"]))
        || !calculated
            .get("potential_energy_ev")
            .and_then(Value::as_f64)
            .is_some_and(f64::is_finite)
    {
        return Err("Saved structure run response does not match its request.".into());
    }
    Ok(run_id)
}

fn validate_relax_run(run: &Value) -> Result<&str, String> {
    let run_id = run
        .get("run_id")
        .and_then(Value::as_str)
        .filter(|id| crate::run_id::valid_run_id(id))
        .ok_or("Saved run has an invalid identifier.")?;
    for field in ["started_at_utc", "finished_at_utc"] {
        if !run
            .get(field)
            .and_then(Value::as_str)
            .is_some_and(is_utc_timestamp)
        {
            return Err("Saved run has invalid timestamps.".into());
        }
    }
    let request = run.get("request").ok_or("Saved run has no request.")?;
    let max_steps = request.get("max_steps").and_then(Value::as_u64);
    let fmax = request.get("fmax_ev_per_angstrom").and_then(Value::as_f64);
    let max_step = request.get("max_step_angstrom").and_then(Value::as_f64);
    if request.get("operation").and_then(Value::as_str) != Some("experimental.emt_structure_relax")
        || request
            .get("structure")
            .and_then(Value::as_object)
            .is_none()
        || !max_steps.is_some_and(|value| (1..=100).contains(&value))
        || !fmax.is_some_and(|value| value.is_finite() && (0.001..=1.0).contains(&value))
        || !max_step.is_some_and(|value| value.is_finite() && (0.001..=0.2).contains(&value))
    {
        return Err("Saved relaxation request is outside the supported pilot contract.".into());
    }

    let response = run
        .get("engine_response")
        .ok_or("Saved run has no engine response.")?;
    let result = response
        .get("result")
        .ok_or("Saved run response has no result payload.")?;
    let input = result
        .get("input")
        .ok_or("Saved run response has no input metadata.")?;
    let calculated = result
        .get("result")
        .ok_or("Saved run response has no calculated values.")?;
    let atom_count = input.get("atom_count").and_then(Value::as_u64);
    let forces = calculated
        .get("final_forces_ev_per_angstrom")
        .and_then(Value::as_array);
    let final_geometry_sites = calculated
        .get("final_geometry")
        .and_then(|geometry| geometry.get("sites"))
        .and_then(Value::as_array);
    let source = input.get("source").and_then(Value::as_object);
    let request_structure = request.get("structure");
    let request_sites = request_structure
        .and_then(|structure| structure.get("sites"))
        .and_then(Value::as_array);
    let force_metrics = forces
        .zip(atom_count)
        .and_then(|(forces, count)| force_metrics(forces, count));
    let force_summaries_match = force_metrics.is_some_and(|(maximum, mean)| {
        calculated
            .get("final_max_force_ev_per_angstrom")
            .and_then(Value::as_f64)
            .is_some_and(|value| close_enough(value, maximum))
            && calculated
                .get("final_mean_force_ev_per_angstrom")
                .and_then(Value::as_f64)
                .is_some_and(|value| close_enough(value, mean))
    });
    let request_site_count_matches = atom_count
        .zip(request_sites.map(|sites| sites.len() as u64))
        .is_some_and(|(count, site_count)| count == site_count);
    let force_ids_match_input = forces.zip(request_sites).is_some_and(|(forces, sites)| {
        forces.len() == sites.len()
            && forces.iter().zip(sites).all(|(force, site)| {
                force.get("id").and_then(Value::as_str) == site.get("id").and_then(Value::as_str)
                    && force.get("element").and_then(Value::as_str)
                        == site.get("element").and_then(Value::as_str)
            })
    });
    let final_geometry_matches_forces = forces
        .zip(final_geometry_sites)
        .is_some_and(|(forces, sites)| force_rows_match_sites(forces, sites, "position_angstrom"));
    let initial_positions_match_request = calculated
        .get("initial_positions_angstrom")
        .and_then(Value::as_array)
        .zip(request_sites)
        .is_some_and(|(positions, sites)| positions_match_sites(positions, sites, "position"));
    let final_positions_match_geometry = calculated
        .get("final_positions_angstrom")
        .and_then(Value::as_array)
        .zip(final_geometry_sites)
        .is_some_and(|(positions, sites)| {
            positions_match_sites(positions, sites, "position_angstrom")
        });
    let final_geometry = calculated.get("final_geometry");
    let initial_cell_vectors = request_structure
        .and_then(|structure| structure.get("cell"))
        .and_then(|cell| cell.get("vectors"));
    let final_cell_vectors =
        final_geometry.and_then(|geometry| geometry.get("cell_vectors_angstrom"));
    let fixed_cell_matches = initial_cell_vectors
        .zip(input.get("cell_vectors_angstrom"))
        .zip(final_cell_vectors)
        .is_some_and(|((initial, reported_input), final_cell)| {
            same_cell_vectors(initial, reported_input) && same_cell_vectors(initial, final_cell)
        });
    let pbc_matches = request_structure
        .and_then(|structure| structure.get("pbc"))
        .zip(input.get("periodic_boundary_conditions"))
        .zip(final_geometry.and_then(|geometry| geometry.get("pbc")))
        .is_some_and(|((request_pbc, reported_input), final_pbc)| {
            same_fully_periodic_pbc(request_pbc, reported_input)
                && same_fully_periodic_pbc(request_pbc, final_pbc)
        });
    let units_match = input.get("coordinate_unit").and_then(Value::as_str) == Some("angstrom")
        && input.get("energy_unit").and_then(Value::as_str) == Some("eV")
        && input.get("force_unit").and_then(Value::as_str) == Some("eV/angstrom");
    if response.get("protocol").and_then(Value::as_str) != Some("averyn.engine-host/1")
        || response.get("request_id").and_then(Value::as_str) != Some(run_id)
        || response.get("status").and_then(Value::as_str) != Some("ok")
        || result.get("schema").and_then(Value::as_str)
            != Some("averyn.engine-structure-relax-result/1")
        || !atom_count.is_some_and(|count| (1..=256).contains(&count))
        || forces.is_none_or(|values| values.len() != atom_count.unwrap_or_default() as usize)
        || !request_site_count_matches
        || !force_ids_match_input
        || force_metrics.is_none()
        || !force_summaries_match
        || !final_geometry_matches_forces
        || !initial_positions_match_request
        || !final_positions_match_geometry
        || !fixed_cell_matches
        || !pbc_matches
        || !units_match
        || !request_structure
            .zip(Some(input))
            .is_some_and(|(structure, input)| source_hash_matches(structure, input))
        || final_geometry_sites
            .is_none_or(|values| values.len() != atom_count.unwrap_or_default() as usize)
        || !source.is_some_and(|source| valid_sha256(&source["sha256"]))
        || input.get("max_steps").and_then(Value::as_u64) != max_steps
        || input.get("fmax_ev_per_angstrom").and_then(Value::as_f64) != fmax
        || input.get("max_step_angstrom").and_then(Value::as_f64) != max_step
        || !calculated
            .get("converged")
            .and_then(Value::as_bool)
            .is_some()
        || !calculated
            .get("steps")
            .and_then(Value::as_u64)
            .is_some_and(|value| max_steps.is_some_and(|limit| value <= limit))
        || !calculated
            .get("final_potential_energy_ev")
            .and_then(Value::as_f64)
            .is_some_and(|value| value.is_finite())
        || !calculated
            .get("final_max_force_ev_per_angstrom")
            .and_then(Value::as_f64)
            .is_some_and(|value| value.is_finite() && value >= 0.0)
    {
        return Err("Saved relaxation response does not match its request.".into());
    }
    Ok(run_id)
}

fn validate_structure_eos_run(run: &Value) -> Result<&str, String> {
    let run_id = run
        .get("run_id")
        .and_then(Value::as_str)
        .filter(|id| crate::run_id::valid_run_id(id))
        .ok_or("Saved run has an invalid identifier.")?;
    for field in ["started_at_utc", "finished_at_utc"] {
        if !run
            .get(field)
            .and_then(Value::as_str)
            .is_some_and(is_utc_timestamp)
        {
            return Err("Saved run has invalid timestamps.".into());
        }
    }
    let request = run.get("request").ok_or("Saved run has no request.")?;
    let points = request.get("points").and_then(Value::as_u64);
    let strain = request
        .get("volume_strain_fraction")
        .and_then(Value::as_f64);
    let (Some(points), Some(strain)) = (points, strain) else {
        return Err("Saved EOS request is outside the supported contract.".into());
    };
    if request.get("operation").and_then(Value::as_str) != Some("experimental.emt_structure_eos")
        || request
            .get("structure")
            .and_then(Value::as_object)
            .is_none()
        || !(5..=21).contains(&points)
        || !(strain.is_finite() && (0.01..=0.10).contains(&strain))
    {
        return Err("Saved EOS request is outside the supported contract.".into());
    }

    let response = run
        .get("engine_response")
        .ok_or("Saved run has no engine response.")?;
    let engine_result = response
        .get("result")
        .ok_or("Saved run response has no result payload.")?;
    let input = engine_result
        .get("input")
        .ok_or("Saved run response has no input metadata.")?;
    let preflight = engine_result
        .get("preflight")
        .ok_or("Saved EOS response has no preflight record.")?;
    let calculated = engine_result
        .get("result")
        .ok_or("Saved run response has no calculated values.")?;
    let fit = calculated
        .get("fit")
        .ok_or("Saved EOS response has no fit record.")?;
    let parameters = fit
        .get("parameters")
        .ok_or("Saved EOS response has no fitted parameters.")?;
    let samples = engine_result
        .get("samples")
        .and_then(Value::as_array)
        .ok_or("Saved EOS response has no samples.")?;
    let positive = |value: Option<&Value>| {
        value
            .and_then(Value::as_f64)
            .is_some_and(|number| number.is_finite() && number > 0.0)
    };
    if response.get("protocol").and_then(Value::as_str) != Some("averyn.engine-host/1")
        || response.get("request_id").and_then(Value::as_str) != Some(run_id)
        || response.get("status").and_then(Value::as_str) != Some("ok")
        || engine_result.get("schema").and_then(Value::as_str)
            != Some("averyn.engine-structure-eos-result/1")
        || input.get("points").and_then(Value::as_u64) != Some(points)
        || input.get("volume_strain_fraction").and_then(Value::as_f64) != Some(strain)
        || input.get("relaxation").and_then(Value::as_str) != Some("none")
        || !preflight
            .get("checks")
            .and_then(Value::as_array)
            .is_some_and(|checks| !checks.is_empty())
        || samples.len() as u64 != points
        || !positive(parameters.get("equilibrium_volume_angstrom3"))
        || !positive(parameters.get("bulk_modulus_gpa"))
        || !parameters
            .get("equilibrium_energy_ev")
            .and_then(Value::as_f64)
            .is_some_and(f64::is_finite)
        || !parameters
            .get("bulk_modulus_prime")
            .and_then(Value::as_f64)
            .is_some_and(f64::is_finite)
        || !fit
            .get("rmse_ev")
            .and_then(Value::as_f64)
            .is_some_and(|value| value.is_finite() && value >= 0.0)
        || fit
            .get("parameter_uncertainty")
            .and_then(|uncertainty| uncertainty.get("status"))
            .and_then(Value::as_str)
            != Some("not_reported")
    {
        return Err("Saved EOS response does not match its request.".into());
    }
    Ok(run_id)
}

fn validate_run(run: &Value) -> Result<&str, String> {
    match run.get("schema").and_then(Value::as_str) {
        Some(RUN_SCHEMA) => validate_eos_run(run),
        Some(STRUCTURE_RUN_SCHEMA) => validate_structure_run(run),
        Some(RELAX_RUN_SCHEMA) => validate_relax_run(run),
        Some(EOS_RUN_SCHEMA) => validate_structure_eos_run(run),
        Some(OPTIMIZE_RUN_SCHEMA) => validate_structure_optimize_run(run),
        _ => Err("Saved run uses an unsupported schema.".into()),
    }
}

fn read_run(directory: &Path, run_id: &str) -> Result<Value, String> {
    if !crate::run_id::valid_run_id(run_id) {
        return Err("Invalid engine-run identifier.".into());
    }
    let path = directory.join(format!("{run_id}.json"));
    let file = File::open(path).map_err(|_| "Saved engine run could not be opened.".to_owned())?;
    if file
        .metadata()
        .map_err(|_| "Saved engine run could not be inspected.".to_owned())?
        .len()
        > MAX_RUN_BYTES as u64
    {
        return Err("Saved engine run exceeds its size limit.".into());
    }
    let mut bytes = Vec::new();
    file.take((MAX_RUN_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Saved engine run could not be read.".to_owned())?;
    if bytes.len() > MAX_RUN_BYTES {
        return Err("Saved engine run exceeds its size limit.".into());
    }
    let run: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "Saved engine run is not valid JSON.".to_owned())?;
    if validate_run(&run)? != run_id {
        return Err("Saved engine run identifier does not match its file.".into());
    }
    Ok(run)
}

fn save_run(directory: &Path, run: &Value) -> Result<(), String> {
    let run_id = validate_run(run)?;
    let bytes = serde_json::to_vec_pretty(run)
        .map_err(|_| "Saved engine run could not be serialized.".to_owned())?;
    if bytes.len() > MAX_RUN_BYTES {
        return Err("Saved engine run exceeds its size limit.".into());
    }
    fs::create_dir_all(directory)
        .map_err(|_| "Local engine-run history folder could not be created.".to_owned())?;
    let mut existing_count = 0;
    for entry in fs::read_dir(directory)
        .map_err(|_| "Local engine-run history could not be inspected.".to_owned())?
    {
        let entry =
            entry.map_err(|_| "Local engine-run history could not be inspected.".to_owned())?;
        if entry
            .path()
            .extension()
            .is_some_and(|extension| extension == "json")
        {
            existing_count += 1;
        }
    }
    if existing_count >= MAX_SAVED_RUNS {
        return Err(
            "Local engine-run history is full; delete a saved run before adding another.".into(),
        );
    }

    let final_path = directory.join(format!("{run_id}.json"));
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temporary_path = directory.join(format!(".{run_id}-{}-{nonce}.tmp", std::process::id()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary_path)
            .map_err(|_| "Temporary engine-run record could not be created.".to_owned())?;
        file.write_all(&bytes)
            .and_then(|()| file.sync_all())
            .map_err(|_| "Engine-run record could not be written safely.".to_owned())?;
        drop(file);
        // A same-directory hard link publishes the completed file atomically
        // and fails rather than replacing an existing run with the same ID.
        fs::hard_link(&temporary_path, &final_path)
            .map_err(|_| "Engine-run identifier already exists or could not be saved.".to_owned())
    })();
    let _ = fs::remove_file(temporary_path);
    result
}

fn list_runs(directory: &Path) -> Result<Vec<Value>, String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("Local engine-run history could not be opened.".into()),
    };
    let mut summaries = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|_| "Local engine-run history could not be read.".to_owned())?;
        let path = entry.path();
        if path.extension().is_none_or(|extension| extension != "json") {
            continue;
        }
        let run_id = path
            .file_stem()
            .and_then(|name| name.to_str())
            .ok_or("Saved engine-run filename is invalid.")?;
        let run = read_run(directory, run_id)?;
        let response_result = &run["engine_response"]["result"];
        if run.get("schema").and_then(Value::as_str) == Some(RUN_SCHEMA) {
            summaries.push(json!({
                "run_id": run_id,
                "finished_at_utc": run["finished_at_utc"],
                "operation": run["request"]["operation"],
                "points": run["request"]["points"],
                "volume_strain_fraction": run["request"]["volume_strain_fraction"],
                "equilibrium_conventional_lattice_angstrom": response_result["result"]["equilibrium_conventional_lattice_angstrom"],
                "bulk_modulus_gpa": response_result["result"]["bulk_modulus_gpa"]
            }));
        } else if run.get("schema").and_then(Value::as_str) == Some(STRUCTURE_RUN_SCHEMA) {
            summaries.push(json!({
                "run_id": run_id,
                "finished_at_utc": run["finished_at_utc"],
                "operation": run["request"]["operation"],
                "atom_count": response_result["input"]["atom_count"],
                "potential_energy_ev": response_result["result"]["potential_energy_ev"],
                "max_force_ev_per_angstrom": response_result["result"]["max_force_ev_per_angstrom"]
            }));
        } else if run.get("schema").and_then(Value::as_str) == Some(OPTIMIZE_RUN_SCHEMA) {
            summaries.push(json!({
                "run_id": run_id,
                "finished_at_utc": run["finished_at_utc"],
                "operation": run["request"]["operation"],
                "mode": run["request"]["mode"],
                "optimizer": run["request"]["optimizer"],
                "atom_count": response_result["input"]["atom_count"],
                "converged": response_result["result"]["converged"],
                "stopped_reason": response_result["result"]["stopped_reason"],
                "steps": response_result["result"]["steps"],
                "final_potential_energy_ev": response_result["result"]["final_potential_energy_ev"],
                "final_max_generalized_force": response_result["result"]["final_max_generalized_force"],
                "final_pressure_gpa": response_result["result"]["final_stress"]["hydrostatic_pressure_gpa"]
            }));
        } else if run.get("schema").and_then(Value::as_str) == Some(EOS_RUN_SCHEMA) {
            summaries.push(json!({
                "run_id": run_id,
                "finished_at_utc": run["finished_at_utc"],
                "operation": run["request"]["operation"],
                "points": run["request"]["points"],
                "volume_strain_fraction": run["request"]["volume_strain_fraction"],
                "atom_count": response_result["input"]["atom_count"],
                "equilibrium_volume_per_atom_angstrom3": response_result["result"]["equilibrium_volume_per_atom_angstrom3"],
                "bulk_modulus_gpa": response_result["result"]["bulk_modulus_gpa"],
                "rmse_ev": response_result["result"]["rmse_ev"]
            }));
        } else {
            summaries.push(json!({
                "run_id": run_id,
                "finished_at_utc": run["finished_at_utc"],
                "operation": run["request"]["operation"],
                "atom_count": response_result["input"]["atom_count"],
                "potential_energy_ev": response_result["result"]["final_potential_energy_ev"],
                "max_force_ev_per_angstrom": response_result["result"]["final_max_force_ev_per_angstrom"],
                "steps": response_result["result"]["steps"],
                "converged": response_result["result"]["converged"]
            }));
        }
        if summaries.len() > MAX_SAVED_RUNS {
            return Err("Local engine-run history exceeds its supported size.".into());
        }
    }
    summaries.sort_by(|left, right| {
        right["finished_at_utc"]
            .as_str()
            .cmp(&left["finished_at_utc"].as_str())
            .then_with(|| left["run_id"].as_str().cmp(&right["run_id"].as_str()))
    });
    Ok(summaries)
}

#[tauri::command]
pub fn list_engine_runs(
    app: AppHandle,
    store: State<'_, EngineRunStore>,
) -> Result<Vec<Value>, String> {
    let _guard = store.lock()?;
    list_runs(&app_runs_directory(&app)?)
}

#[tauri::command]
pub fn load_engine_run(
    app: AppHandle,
    store: State<'_, EngineRunStore>,
    run_id: String,
) -> Result<Value, String> {
    let _guard = store.lock()?;
    read_run(&app_runs_directory(&app)?, &run_id)
}

#[tauri::command]
pub fn delete_engine_run(
    app: AppHandle,
    store: State<'_, EngineRunStore>,
    run_id: String,
) -> Result<bool, String> {
    let _guard = store.lock()?;
    delete_run(&app_runs_directory(&app)?, &run_id)
}

fn delete_run(directory: &Path, run_id: &str) -> Result<bool, String> {
    if !crate::run_id::valid_run_id(run_id) {
        return Err("Invalid engine-run identifier.".into());
    }
    let path = directory.join(format!("{run_id}.json"));
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("Saved engine run could not be deleted.".into()),
    }
}

#[tauri::command]
pub fn save_engine_run(
    app: AppHandle,
    store: State<'_, EngineRunStore>,
    run: Value,
) -> Result<(), String> {
    let _guard = store.lock()?;
    save_run(&app_runs_directory(&app)?, &run)
}

#[cfg(test)]
mod tests {
    use super::{MAX_SAVED_RUNS, delete_run, list_runs, read_run, save_run};
    use serde_json::json;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temporary_directory() -> std::path::PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock after Unix epoch")
            .as_nanos();
        std::env::temp_dir().join(format!("averyn-engine-runs-{}-{nonce}", std::process::id()))
    }

    fn sample_run(run_id: &str) -> serde_json::Value {
        json!({
            "schema": "averyn.materials-engine-run/1",
            "run_id": run_id,
            "started_at_utc": "2026-10-25T12:00:00.000Z",
            "finished_at_utc": "2026-10-25T12:00:01.000Z",
            "request": {"operation": "experimental.emt_fcc_cu_eos", "points": 9, "volume_strain_fraction": 0.04},
            "engine_response": {
                "protocol": "averyn.engine-host/1", "request_id": run_id, "status": "ok",
                "result": {
                    "schema": "averyn.engine-pilot/1",
                    "input": {"volume_points": 9, "volume_strain_fraction": 0.04},
                    "result": {"equilibrium_conventional_lattice_angstrom": 3.5898, "bulk_modulus_gpa": 134.4}
                }
            },
            "interpretation": "Pilot fixture"
        })
    }

    fn sample_structure_run(run_id: &str) -> serde_json::Value {
        json!({
            "schema": "averyn.materials-engine-run/2",
            "run_id": run_id,
            "started_at_utc": "2026-10-30T12:00:00.000Z",
            "finished_at_utc": "2026-10-30T12:00:01.000Z",
            "request": {
                "operation": "experimental.emt_structure_static",
                "structure": {
                    "name": "Cu",
                    "source": {"sha256": "a".repeat(64)},
                    "sites": [{"id": "0", "element": "Cu", "position": [0.0, 0.0, 0.0]}],
                    "cell": {"vectors": [[3.6, 0.0, 0.0], [0.0, 3.6, 0.0], [0.0, 0.0, 3.6]], "volume": 46.656},
                    "pbc": [true, true, true]
                }
            },
            "engine_response": {
                "protocol": "averyn.engine-host/1", "request_id": run_id, "status": "ok",
                "result": {
                    "schema": "averyn.engine-structure-result/1",
                    "software": {"ase_version": "3.29.0"},
                    "input": {
                        "atom_count": 1,
                        "source": {"sha256": "a".repeat(64)},
                        "coordinate_unit": "angstrom",
                        "energy_unit": "eV",
                        "force_unit": "eV/angstrom",
                        "cell_vectors_angstrom": [[3.6, 0.0, 0.0], [0.0, 3.6, 0.0], [0.0, 0.0, 3.6]],
                        "periodic_boundary_conditions": [true, true, true]
                    },
                    "result": {
                        "potential_energy_ev": -0.1,
                        "potential_energy_per_atom_ev": -0.1,
                        "max_force_ev_per_angstrom": 0.0,
                        "mean_force_ev_per_angstrom": 0.0,
                        "forces_ev_per_angstrom": [{
                            "id": "0", "element": "Cu",
                            "position_angstrom": [0.0, 0.0, 0.0],
                            "force_ev_per_angstrom": [0.0, 0.0, 0.0],
                            "force_magnitude_ev_per_angstrom": 0.0
                        }]
                    }
                }
            }
        })
    }

    fn sample_relax_run(run_id: &str) -> serde_json::Value {
        json!({
            "schema": "averyn.materials-engine-run/3",
            "run_id": run_id,
            "started_at_utc": "2026-10-31T12:00:00.000Z",
            "finished_at_utc": "2026-10-31T12:00:01.000Z",
            "request": {
                "operation": "experimental.emt_structure_relax",
                "structure": {
                    "name": "Cu",
                    "source": {"sha256": "a".repeat(64)},
                    "sites": [{"id": "0", "element": "Cu", "position": [0.0, 0.0, 0.0]}],
                    "cell": {"vectors": [[3.6, 0.0, 0.0], [0.0, 3.6, 0.0], [0.0, 0.0, 3.6]], "volume": 46.656},
                    "pbc": [true, true, true]
                },
                "max_steps": 100,
                "fmax_ev_per_angstrom": 0.02,
                "max_step_angstrom": 0.08
            },
            "engine_response": {
                "protocol": "averyn.engine-host/1", "request_id": run_id, "status": "ok",
                "result": {
                    "schema": "averyn.engine-structure-relax-result/1",
                    "software": {"ase_version": "3.29.0"},
                    "input": {
                        "atom_count": 1,
                        "source": {"sha256": "a".repeat(64)},
                        "coordinate_unit": "angstrom",
                        "energy_unit": "eV",
                        "force_unit": "eV/angstrom",
                        "cell_vectors_angstrom": [[3.6, 0.0, 0.0], [0.0, 3.6, 0.0], [0.0, 0.0, 3.6]],
                        "periodic_boundary_conditions": [true, true, true],
                        "max_steps": 100,
                        "fmax_ev_per_angstrom": 0.02,
                        "max_step_angstrom": 0.08
                    },
                    "result": {
                        "converged": true,
                        "steps": 3,
                        "initial_positions_angstrom": [[0.0, 0.0, 0.0]],
                        "final_positions_angstrom": [[0.1, 0.0, 0.0]],
                        "final_potential_energy_ev": -0.1,
                        "final_max_force_ev_per_angstrom": 0.001,
                        "final_mean_force_ev_per_angstrom": 0.001,
                        "final_geometry": {
                            "cell_vectors_angstrom": [[3.6, 0.0, 0.0], [0.0, 3.6, 0.0], [0.0, 0.0, 3.6]],
                            "pbc": [true, true, true],
                            "sites": [{"id": "0", "element": "Cu", "position_angstrom": [0.1, 0.0, 0.0]}]
                        },
                        "final_forces_ev_per_angstrom": [{
                            "id": "0", "element": "Cu",
                            "position_angstrom": [0.1, 0.0, 0.0],
                            "force_ev_per_angstrom": [0.001, 0.0, 0.0],
                            "force_magnitude_ev_per_angstrom": 0.001
                        }]
                    }
                }
            }
        })
    }

    #[test]
    fn saves_lists_reopens_and_deletes_run_without_overwrite() {
        let directory = temporary_directory();
        let run = sample_run("run-1");
        save_run(&directory, &run).expect("save valid run");
        assert_eq!(read_run(&directory, "run-1").expect("reopen run"), run);
        assert_eq!(list_runs(&directory).expect("list saved runs").len(), 1);
        assert!(
            save_run(&directory, &run).is_err(),
            "duplicate IDs must not overwrite"
        );
        assert!(delete_run(&directory, "run-1").expect("delete run"));
        assert!(list_runs(&directory).expect("list after delete").is_empty());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn rejects_unsupported_or_path_like_saved_run_ids() {
        let directory = temporary_directory();
        assert!(save_run(&directory, &sample_run("../outside")).is_err());
        assert!(read_run(&directory, "../outside").is_err());
        let mut oversized = sample_run("run-big");
        oversized["interpretation"] = "x".repeat(super::MAX_RUN_BYTES).into();
        assert!(save_run(&directory, &oversized).is_err());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn refuses_to_grow_history_past_the_declared_record_limit() {
        let directory = temporary_directory();
        fs::create_dir_all(&directory).expect("create fixture directory");
        for index in 0..MAX_SAVED_RUNS {
            fs::write(directory.join(format!("run-{index}.json")), "{}").expect("fill history");
        }
        assert!(save_run(&directory, &sample_run("new-run")).is_err());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn malformed_history_fails_closed_instead_of_being_silently_omitted() {
        let directory = temporary_directory();
        fs::create_dir_all(&directory).expect("create fixture directory");
        fs::write(directory.join("run-bad.json"), "not json").expect("write malformed fixture");
        assert!(list_runs(&directory).is_err());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn saves_and_lists_structure_static_run_v2() {
        let directory = temporary_directory();
        let run = sample_structure_run("static-1");
        save_run(&directory, &run).expect("save valid structure run");
        let summaries = list_runs(&directory).expect("list structure run");
        assert_eq!(
            summaries[0]["operation"],
            "experimental.emt_structure_static"
        );
        assert_eq!(summaries[0]["atom_count"], 1);
        assert_eq!(summaries[0]["potential_energy_ev"], -0.1);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn accepts_the_archived_native_static_run_with_full_force_rows() {
        let run: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/engine-run-cu-emt.json"))
                .expect("archived native run is valid JSON");
        assert_eq!(
            super::validate_run(&run).expect("archived native static run remains readable"),
            "f48c246b-f1a0-466c-ab6c-c149a859f142"
        );
    }

    #[test]
    fn rejects_static_force_rows_that_do_not_match_the_registered_geometry_and_metrics() {
        let mut malformed_vector = sample_structure_run("static-bad-vector");
        malformed_vector["engine_response"]["result"]["result"]["forces_ev_per_angstrom"][0]["force_ev_per_angstrom"] =
            json!([0.0, "not-a-number", 0.0]);
        assert!(super::validate_run(&malformed_vector).is_err());

        let mut wrong_position = sample_structure_run("static-wrong-position");
        wrong_position["engine_response"]["result"]["result"]["forces_ev_per_angstrom"][0]["position_angstrom"] =
            json!([0.5, 0.0, 0.0]);
        assert!(super::validate_run(&wrong_position).is_err());

        let mut wrong_summary = sample_structure_run("static-wrong-summary");
        wrong_summary["engine_response"]["result"]["result"]["potential_energy_per_atom_ev"] =
            json!(4.0);
        assert!(super::validate_run(&wrong_summary).is_err());
    }

    fn sample_eos_run(run_id: &str) -> serde_json::Value {
        let samples: Vec<serde_json::Value> = (1..=5)
            .map(|index| {
                json!({
                    "index": index,
                    "volume_factor": 1.0,
                    "cell_volume_angstrom3": 11.5 + 0.1 * index as f64,
                    "volume_per_atom_angstrom3": 11.5 + 0.1 * index as f64,
                    "energy_ev": -0.007,
                    "energy_per_atom_ev": -0.007
                })
            })
            .collect();
        json!({
            "schema": "averyn.materials-engine-run/4",
            "run_id": run_id,
            "started_at_utc": "2026-11-06T12:00:00.000Z",
            "finished_at_utc": "2026-11-06T12:00:02.000Z",
            "request": {
                "operation": "experimental.emt_structure_eos",
                "structure": {
                    "name": "Cu",
                    "source": {"sha256": "a".repeat(64)},
                    "sites": [{"id": "0", "element": "Cu", "position": [0.0, 0.0, 0.0]}],
                    "cell": {"vectors": [[2.55, 0.0, 0.0], [0.0, 2.55, 0.0], [0.0, 0.0, 2.55]], "volume": 16.581375},
                    "pbc": [true, true, true]
                },
                "points": 5,
                "volume_strain_fraction": 0.04
            },
            "engine_response": {
                "protocol": "averyn.engine-host/1", "request_id": run_id, "status": "ok",
                "result": {
                    "schema": "averyn.engine-structure-eos-result/1",
                    "software": {"ase_version": "3.29.0"},
                    "input": {
                        "atom_count": 1,
                        "points": 5,
                        "volume_strain_fraction": 0.04,
                        "relaxation": "none",
                        "scaling": "isotropic cell scaling; fractional coordinates preserved"
                    },
                    "preflight": {"checks": [{"id": "species", "status": "pass", "detail": "Cu"}]},
                    "samples": samples,
                    "result": {
                        "equilibrium_volume_per_atom_angstrom3": 11.56,
                        "bulk_modulus_gpa": 134.4,
                        "rmse_ev": 1.8e-7,
                        "fit": {
                            "parameters": {
                                "equilibrium_volume_angstrom3": 11.56,
                                "equilibrium_energy_ev": -0.007,
                                "bulk_modulus_gpa": 134.4,
                                "bulk_modulus_prime": 4.22
                            },
                            "rmse_ev": 1.8e-7,
                            "parameter_uncertainty": {"status": "not_reported"}
                        }
                    }
                }
            }
        })
    }

    #[test]
    fn saves_lists_and_reopens_eos_run_v4_with_reproduction_inputs() {
        let directory = temporary_directory();
        let run = sample_eos_run("eos-1");
        save_run(&directory, &run).expect("save valid EOS run");
        assert_eq!(read_run(&directory, "eos-1").expect("reopen EOS run"), run);
        let summaries = list_runs(&directory).expect("list EOS run");
        assert_eq!(summaries[0]["operation"], "experimental.emt_structure_eos");
        assert_eq!(summaries[0]["points"], 5);
        assert_eq!(summaries[0]["bulk_modulus_gpa"], 134.4);
        // Reproduction inputs (full structure, points, strain) stay with the record.
        assert!(run["request"]["structure"].is_object());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn rejects_eos_run_whose_response_disagrees_with_the_request() {
        let mut points_mismatch = sample_eos_run("eos-bad-points");
        points_mismatch["request"]["points"] = json!(7);
        assert!(super::validate_run(&points_mismatch).is_err());

        let mut no_uncertainty_claim = sample_eos_run("eos-uncertainty");
        no_uncertainty_claim["engine_response"]["result"]["result"]["fit"]["parameter_uncertainty"]
            ["status"] = json!("reported");
        assert!(super::validate_run(&no_uncertainty_claim).is_err());

        let mut relaxed = sample_eos_run("eos-relaxed");
        relaxed["engine_response"]["result"]["input"]["relaxation"] = json!("bfgs");
        assert!(super::validate_run(&relaxed).is_err());

        let mut out_of_range = sample_eos_run("eos-range");
        out_of_range["request"]["volume_strain_fraction"] = json!(0.2);
        assert!(super::validate_run(&out_of_range).is_err());
    }

    fn sample_optimize_run(run_id: &str, mode: &str, converged: bool) -> serde_json::Value {
        let cell_a = json!([[3.6, 0.0, 0.0], [0.0, 3.6, 0.0], [0.0, 0.0, 3.6]]);
        let cell_b = if mode == "positions" {
            cell_a.clone()
        } else {
            json!([[3.59, 0.0, 0.0], [0.0, 3.59, 0.0], [0.0, 0.0, 3.59]])
        };
        let frac_a = json!([[0.0, 0.0, 0.0]]);
        let frac_b = if mode == "cell" {
            json!([[0.0, 0.0, 0.0]])
        } else {
            json!([[0.01, 0.0, 0.0]])
        };
        let stop = if converged {
            "fmax_reached"
        } else {
            "max_steps_reached"
        };
        json!({
            "schema": "averyn.materials-engine-run/5",
            "run_id": run_id,
            "started_at_utc": "2026-11-06T12:00:00.000Z",
            "finished_at_utc": "2026-11-06T12:00:03.000Z",
            "request": {
                "operation": "experimental.emt_structure_optimize",
                "structure": {"name": "Cu", "source": {"sha256": "a".repeat(64)}},
                "mode": mode,
                "optimizer": "FIRE",
                "fmax_ev_per_angstrom": 0.02,
                "max_steps": 100,
                "max_step_angstrom": 0.08
            },
            "engine_response": {
                "protocol": "averyn.engine-host/1", "request_id": run_id, "status": "ok",
                "result": {
                    "schema": "averyn.engine-structure-optimize-result/1",
                    "input": {"atom_count": 1, "mode": mode, "optimizer": "FIRE", "max_steps": 100, "fmax_ev_per_angstrom": 0.02},
                    "result": {
                        "converged": converged,
                        "stopped_reason": stop,
                        "steps": 3,
                        "final_potential_energy_ev": -0.007,
                        "final_max_generalized_force": 0.01,
                        "final_stress": {"stress_voigt_gpa": [0.1, 0.1, 0.1, 0.0, 0.0, 0.0], "hydrostatic_pressure_gpa": -0.1},
                        "initial_cell": {"vectors_angstrom": cell_a.clone()},
                        "final_cell": {"vectors_angstrom": cell_b},
                        "initial_scaled_positions": frac_a.clone(),
                        "final_scaled_positions": frac_b,
                        "trace": [{"step": 0}, {"step": 3}]
                    }
                }
            }
        })
    }

    #[test]
    fn saves_lists_and_reopens_optimization_run_v5() {
        let directory = temporary_directory();
        let run = sample_optimize_run("opt-1", "cell", true);
        save_run(&directory, &run).expect("save valid optimization run");
        assert_eq!(read_run(&directory, "opt-1").expect("reopen"), run);
        let summaries = list_runs(&directory).expect("list optimization run");
        assert_eq!(summaries[0]["mode"], "cell");
        assert_eq!(summaries[0]["converged"], true);
        assert_eq!(summaries[0]["stopped_reason"], "fmax_reached");
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn step_limit_run_is_stored_only_as_not_converged() {
        let run = sample_optimize_run("opt-limit", "positions", false);
        assert!(super::validate_run(&run).is_ok());
        let mut false_claim = sample_optimize_run("opt-false", "positions", false);
        false_claim["engine_response"]["result"]["result"]["converged"] = json!(true);
        assert!(
            super::validate_run(&false_claim).is_err(),
            "converged flag must match fmax_reached"
        );
        let mut wrong_stop = sample_optimize_run("opt-stop", "positions", false);
        wrong_stop["engine_response"]["result"]["result"]["stopped_reason"] = json!("fmax_reached");
        assert!(super::validate_run(&wrong_stop).is_err());
    }

    #[test]
    fn rejects_optimization_records_that_violate_their_constraints() {
        // Cell mode must not move fractional coordinates.
        let mut cell_moved = sample_optimize_run("opt-cell", "positions", true);
        cell_moved["request"]["mode"] = json!("cell");
        cell_moved["engine_response"]["result"]["input"]["mode"] = json!("cell");
        cell_moved["engine_response"]["result"]["result"]["final_scaled_positions"] =
            json!([[0.01, 0.0, 0.0]]);
        assert!(super::validate_run(&cell_moved).is_err());
        // Positional mode must not change the cell.
        let mut cell_changed = sample_optimize_run("opt-pos", "cell", true);
        cell_changed["request"]["mode"] = json!("positions");
        cell_changed["engine_response"]["result"]["input"]["mode"] = json!("positions");
        cell_changed["engine_response"]["result"]["result"]["final_scaled_positions"] =
            json!([[0.0, 0.0, 0.0]]);
        assert!(super::validate_run(&cell_changed).is_err());
        // Unknown modes and out-of-range limits are rejected.
        let mut bad_mode = sample_optimize_run("opt-mode", "cell", true);
        bad_mode["request"]["mode"] = json!("volume");
        assert!(super::validate_run(&bad_mode).is_err());
        let mut bad_steps = sample_optimize_run("opt-steps", "cell", true);
        bad_steps["request"]["max_steps"] = json!(101);
        assert!(super::validate_run(&bad_steps).is_err());
    }

    #[test]
    fn saves_and_lists_bounded_relaxation_run_v3() {
        let directory = temporary_directory();
        let run = sample_relax_run("relax-1");
        save_run(&directory, &run).expect("save valid relaxation run");
        let summaries = list_runs(&directory).expect("list relaxation run");
        assert_eq!(
            summaries[0]["operation"],
            "experimental.emt_structure_relax"
        );
        assert_eq!(summaries[0]["atom_count"], 1);
        assert_eq!(summaries[0]["potential_energy_ev"], -0.1);
        assert_eq!(summaries[0]["steps"], 3);
        assert_eq!(summaries[0]["converged"], true);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn rejects_relaxation_force_rows_that_disagree_with_the_final_geometry() {
        let mut run = sample_relax_run("relax-wrong-final-geometry");
        run["engine_response"]["result"]["result"]["final_geometry"]["sites"][0]["position_angstrom"] =
            json!([0.2, 0.0, 0.0]);
        assert!(super::validate_run(&run).is_err());

        let mut run = sample_relax_run("relax-wrong-force-summary");
        run["engine_response"]["result"]["result"]["final_mean_force_ev_per_angstrom"] = json!(0.5);
        assert!(super::validate_run(&run).is_err());

        let mut run = sample_relax_run("relax-disagreeing-position-array");
        run["engine_response"]["result"]["result"]["final_positions_angstrom"][0] =
            json!([0.2, 0.0, 0.0]);
        assert!(super::validate_run(&run).is_err());
    }
}
