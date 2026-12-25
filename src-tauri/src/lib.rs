mod data_root;
mod engine;
mod engine_config;
#[cfg(test)]
mod engine_diagnostics;
mod engine_handoff_save;
mod engine_runs;
mod eos_fit;
mod gpaw;
mod gpaw_launch;
mod gpaw_studies;
mod instance_guard;
mod managed_runtime;
mod notices;
mod performance_records;
mod process_tree;
mod project_save;
mod run_id;
mod scientific_materials;
mod scientific_plans;
mod store_listing;
mod webview_guard;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if !webview_guard::runtime_available() {
        std::process::exit(1);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            use tauri::Manager;
            // The engine's interpreter is resolved once at start: the explicit environment variable, then the configuration file.
            let config_dir = crate::data_root::app_data_root(app.handle()).ok();
            // One Averyn per data folder: a second copy would race the first on saves. The guard lives as long as the process.
            if let Some(root) = config_dir.as_deref() {
                match instance_guard::acquire(root) {
                    Ok(guard) => {
                        app.manage(guard);
                    }
                    Err(()) => {
                        let (title, body) = instance_guard::already_running_message();
                        webview_guard::show_error(&title, &body);
                        std::process::exit(0);
                    }
                }
            }

            let resolved = engine_config::resolve(
                std::env::var_os("AVERYN_PYTHON_EXECUTABLE"),
                config_dir.as_deref(),
            );
            app.manage(engine::EngineManager::with_python(resolved.python.clone()));
            app.manage(engine_config::ActiveConfig(resolved));
            Ok(())
        })
        .manage(engine_runs::EngineRunStore::default())
        .manage(engine_config::PendingInterpreter::default())
        .manage(managed_runtime::RuntimeBusy::default())
        .manage(gpaw::GpawRunIndex::default())
        .manage(gpaw::GpawHost::default())
        .manage(scientific_materials::MaterialStore::default())
        .manage(scientific_plans::PlanStore::default())
        .manage(performance_records::PerformanceStore::default())
        .invoke_handler(tauri::generate_handler![
            data_root::data_root_status,
            engine::detect_engine_environment,
            engine::run_engine_pilot,
            engine::run_engine_structure_static,
            engine::run_engine_structure_relax,
            engine::run_engine_structure_eos,
            engine::run_engine_structure_optimize,
            engine::cancel_engine_pilot,
            engine_handoff_save::save_engine_result_handoff,
            engine_runs::list_engine_runs,
            engine_runs::load_engine_run,
            engine_runs::save_engine_run,
            engine_runs::delete_engine_run,
            gpaw::gpaw_detect,
            gpaw::gpaw_start_static,
            gpaw::gpaw_run_status,
            gpaw::gpaw_cancel_run,
            gpaw::gpaw_list_runs,
            gpaw::gpaw_load_run,
            gpaw_studies::gpaw_list_studies,
            gpaw_studies::gpaw_load_study,
            gpaw_studies::gpaw_import_study,
            gpaw_studies::gpaw_load_artifact,
            gpaw_studies::gpaw_save_package,
            gpaw_studies::gpaw_export_artifact,
            eos_fit::run_eos_fit,
            engine_config::engine_config_status,
            engine_config::engine_pick_interpreter,
            engine_config::engine_verify_pending,
            engine_config::engine_confirm_interpreter,
            engine_config::engine_reset_interpreter,
            managed_runtime::engine_runtime_status,
            notices::third_party_notices,
            managed_runtime::engine_runtime_create,
            managed_runtime::engine_runtime_remove,
            engine_config::engine_discard_pending,
            project_save::save_native_project,
            scientific_materials::list_scientific_materials,
            scientific_materials::load_scientific_material,
            scientific_materials::create_scientific_material,
            scientific_materials::delete_scientific_material,
            scientific_plans::list_campaign_plans,
            scientific_plans::load_campaign_plan,
            scientific_plans::create_campaign_plan,
            scientific_plans::discard_campaign_plan,
            performance_records::performance_import,
            performance_records::performance_list,
            performance_records::performance_load,
            performance_records::performance_discard
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
