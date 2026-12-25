use tauri::AppHandle;
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;

use crate::project_save::write_bytes_atomically;

const MAX_HANDOFF_BYTES: usize = 64 * 1024 * 1024;
const HANDOFF_ENTRIES: [&str; 4] = [
    "engine-result-handoff.json",
    "engine-result.json",
    "ro-crate-metadata.json",
    "structure.extxyz",
];

#[tauri::command]
#[cfg(desktop)]
pub async fn save_engine_result_handoff(
    app: AppHandle,
    suggested_name: String,
    bytes: Vec<u8>,
) -> Result<bool, String> {
    validate_handoff(&suggested_name, &bytes)?;

    let selected_path = app
        .dialog()
        .file()
        .set_file_name(suggested_name)
        .add_filter("Averyn engine result handoff", &["zip"])
        .blocking_save_file();
    let Some(selected_path) = selected_path else {
        return Ok(false);
    };
    let selected_path = selected_path
        .into_path()
        .map_err(|_| "The selected handoff path is not a local file path.".to_owned())?;

    write_bytes_atomically(&selected_path, &bytes)?;
    Ok(true)
}

#[tauri::command]
#[cfg(mobile)]
pub async fn save_engine_result_handoff(
    _app: AppHandle,
    _suggested_name: String,
    _bytes: Vec<u8>,
) -> Result<bool, String> {
    Err("Native engine result export is not available on this mobile target yet.".into())
}

fn validate_handoff(name: &str, bytes: &[u8]) -> Result<(), String> {
    if name.is_empty()
        || name.len() > 180
        || !name.ends_with(".zip")
        || name.trim() != name
        || name
            .chars()
            .any(|character| character.is_control() || "<>:\"/\\|?*".contains(character))
    {
        return Err("The suggested handoff filename is invalid.".into());
    }
    if bytes.is_empty() || bytes.len() > MAX_HANDOFF_BYTES {
        return Err("The engine result handoff must be nonempty and no larger than 64 MiB.".into());
    }
    validate_handoff_archive(bytes)
}

fn validate_handoff_archive(bytes: &[u8]) -> Result<(), String> {
    const EOCD_SIZE: usize = 22;
    const CENTRAL_HEADER_SIZE: usize = 46;
    const LOCAL_HEADER_SIZE: usize = 30;

    let invalid =
        || "The engine result handoff is not a complete supported ZIP archive.".to_owned();
    if bytes.len() < EOCD_SIZE {
        return Err(invalid());
    }

    let last_eocd_start = bytes.len() - EOCD_SIZE;
    let search_start = bytes.len().saturating_sub(EOCD_SIZE + u16::MAX as usize);
    let signature_end = last_eocd_start + 4;
    let eocd_offset = bytes[search_start..signature_end]
        .windows(4)
        .rposition(|window| window == b"PK\x05\x06")
        .map(|relative| search_start + relative)
        .ok_or_else(invalid)?;

    let comment_length = read_zip_u16(bytes, eocd_offset + 20).ok_or_else(invalid)? as usize;
    if eocd_offset
        .checked_add(EOCD_SIZE)
        .and_then(|end| end.checked_add(comment_length))
        != Some(bytes.len())
    {
        return Err(invalid());
    }

    let disk_number = read_zip_u16(bytes, eocd_offset + 4).ok_or_else(invalid)?;
    let central_disk = read_zip_u16(bytes, eocd_offset + 6).ok_or_else(invalid)?;
    let entries_on_disk = read_zip_u16(bytes, eocd_offset + 8).ok_or_else(invalid)?;
    let entry_count = read_zip_u16(bytes, eocd_offset + 10).ok_or_else(invalid)?;
    let central_size = read_zip_u32(bytes, eocd_offset + 12).ok_or_else(invalid)? as usize;
    let central_offset = read_zip_u32(bytes, eocd_offset + 16).ok_or_else(invalid)? as usize;
    if disk_number != 0
        || central_disk != 0
        || entries_on_disk != entry_count
        || entry_count as usize != HANDOFF_ENTRIES.len()
    {
        return Err(invalid());
    }

    let central_end = central_offset
        .checked_add(central_size)
        .ok_or_else(invalid)?;
    if central_end != eocd_offset {
        return Err(invalid());
    }

    let mut position = central_offset;
    let mut found_entries = [false; HANDOFF_ENTRIES.len()];
    let mut uncompressed_total = 0usize;
    let mut local_ranges = Vec::with_capacity(HANDOFF_ENTRIES.len());

    for _ in 0..entry_count {
        let header_end = position
            .checked_add(CENTRAL_HEADER_SIZE)
            .ok_or_else(invalid)?;
        let header = bytes.get(position..header_end).ok_or_else(invalid)?;
        if &header[..4] != b"PK\x01\x02" {
            return Err(invalid());
        }

        let flags = read_zip_u16(bytes, position + 8).ok_or_else(invalid)?;
        let compression = read_zip_u16(bytes, position + 10).ok_or_else(invalid)?;
        let expected_crc = read_zip_u32(bytes, position + 16).ok_or_else(invalid)?;
        let compressed_size = read_zip_u32(bytes, position + 20).ok_or_else(invalid)? as usize;
        let uncompressed_size = read_zip_u32(bytes, position + 24).ok_or_else(invalid)? as usize;
        let name_length = read_zip_u16(bytes, position + 28).ok_or_else(invalid)? as usize;
        let extra_length = read_zip_u16(bytes, position + 30).ok_or_else(invalid)? as usize;
        let entry_comment_length = read_zip_u16(bytes, position + 32).ok_or_else(invalid)? as usize;
        let disk_start = read_zip_u16(bytes, position + 34).ok_or_else(invalid)?;
        let local_offset = read_zip_u32(bytes, position + 42).ok_or_else(invalid)? as usize;

        if flags & (0x0001 | 0x0008) != 0
            || !matches!(compression, 0 | 8)
            || disk_start != 0
            || uncompressed_size == 0
        {
            return Err(invalid());
        }
        uncompressed_total = uncompressed_total
            .checked_add(uncompressed_size)
            .filter(|total| *total <= MAX_HANDOFF_BYTES)
            .ok_or_else(invalid)?;

        let variable_length = name_length
            .checked_add(extra_length)
            .and_then(|length| length.checked_add(entry_comment_length))
            .ok_or_else(invalid)?;
        let entry_end = header_end
            .checked_add(variable_length)
            .ok_or_else(invalid)?;
        let name_bytes = bytes
            .get(header_end..header_end + name_length)
            .ok_or_else(invalid)?;
        let name = std::str::from_utf8(name_bytes).map_err(|_| invalid())?;
        let entry_index = HANDOFF_ENTRIES
            .iter()
            .position(|required| *required == name)
            .ok_or_else(invalid)?;
        if found_entries[entry_index] {
            return Err(invalid());
        }
        found_entries[entry_index] = true;

        let local_end = local_offset
            .checked_add(LOCAL_HEADER_SIZE)
            .ok_or_else(invalid)?;
        let local_header = bytes.get(local_offset..local_end).ok_or_else(invalid)?;
        if &local_header[..4] != b"PK\x03\x04"
            || local_offset >= central_offset
            || read_zip_u16(bytes, local_offset + 6) != Some(flags)
            || read_zip_u16(bytes, local_offset + 8) != Some(compression)
        {
            return Err(invalid());
        }

        let local_name_length =
            read_zip_u16(bytes, local_offset + 26).ok_or_else(invalid)? as usize;
        let local_extra_length =
            read_zip_u16(bytes, local_offset + 28).ok_or_else(invalid)? as usize;
        let local_name_start = local_end;
        let data_start = local_name_start
            .checked_add(local_name_length)
            .and_then(|offset| offset.checked_add(local_extra_length))
            .ok_or_else(invalid)?;
        let local_name_end = local_name_start
            .checked_add(local_name_length)
            .ok_or_else(invalid)?;
        if bytes.get(local_name_start..local_name_end) != Some(name_bytes) {
            return Err(invalid());
        }

        let data_end = data_start
            .checked_add(compressed_size)
            .ok_or_else(invalid)?;
        if data_end > central_offset {
            return Err(invalid());
        }
        if read_zip_u32(bytes, local_offset + 14) != Some(expected_crc)
            || read_zip_u32(bytes, local_offset + 18) != Some(compressed_size as u32)
            || read_zip_u32(bytes, local_offset + 22) != Some(uncompressed_size as u32)
        {
            return Err(invalid());
        }
        local_ranges.push((local_offset, data_end));

        position = entry_end;
    }

    if position != central_end || found_entries.iter().any(|found| !found) {
        return Err(invalid());
    }
    local_ranges.sort_unstable();
    if local_ranges.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return Err(invalid());
    }
    Ok(())
}

fn read_zip_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let value = bytes.get(offset..offset.checked_add(2)?)?;
    Some(u16::from_le_bytes([value[0], value[1]]))
}

fn read_zip_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let value = bytes.get(offset..offset.checked_add(4)?)?;
    Some(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
}

#[cfg(test)]
mod tests {
    use super::validate_handoff;

    fn valid_handoff_zip() -> Vec<u8> {
        fn push_u16(bytes: &mut Vec<u8>, value: u16) {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        fn push_u32(bytes: &mut Vec<u8>, value: u32) {
            bytes.extend_from_slice(&value.to_le_bytes());
        }

        let names = [
            "engine-result-handoff.json",
            "engine-result.json",
            "ro-crate-metadata.json",
            "structure.extxyz",
        ];
        let mut archive = Vec::new();
        let mut central = Vec::new();

        for name in names {
            let name_bytes = name.as_bytes();
            let local_offset = archive.len() as u32;
            archive.extend_from_slice(b"PK\x03\x04");
            push_u16(&mut archive, 20);
            push_u16(&mut archive, 0);
            push_u16(&mut archive, 0);
            push_u16(&mut archive, 0);
            push_u16(&mut archive, 0);
            push_u32(&mut archive, 0xd202_ef8d);
            push_u32(&mut archive, 1);
            push_u32(&mut archive, 1);
            push_u16(&mut archive, name_bytes.len() as u16);
            push_u16(&mut archive, 0);
            archive.extend_from_slice(name_bytes);
            archive.push(0);

            central.extend_from_slice(b"PK\x01\x02");
            push_u16(&mut central, 20);
            push_u16(&mut central, 20);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u32(&mut central, 0xd202_ef8d);
            push_u32(&mut central, 1);
            push_u32(&mut central, 1);
            push_u16(&mut central, name_bytes.len() as u16);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u32(&mut central, 0);
            push_u32(&mut central, local_offset);
            central.extend_from_slice(name_bytes);
        }

        let central_offset = archive.len() as u32;
        let central_size = central.len() as u32;
        archive.extend_from_slice(&central);
        archive.extend_from_slice(b"PK\x05\x06");
        push_u16(&mut archive, 0);
        push_u16(&mut archive, 0);
        push_u16(&mut archive, names.len() as u16);
        push_u16(&mut archive, names.len() as u16);
        push_u32(&mut archive, central_size);
        push_u32(&mut archive, central_offset);
        push_u16(&mut archive, 0);
        archive
    }

    #[test]
    fn accepts_a_bounded_complete_handoff_zip_with_a_safe_filename() {
        validate_handoff("fcc-cu.run-1.handoff.zip", &valid_handoff_zip())
            .expect("accept a structurally valid handoff ZIP");
    }

    #[test]
    fn accepts_the_frontend_fflate_handoff_fixture() {
        let archive = include_bytes!("../tests/fixtures/fflate-engine-result-handoff.zip");
        validate_handoff("fcc-cu.run-1.handoff.zip", archive)
            .expect("accept the frontend ZIP library's handoff layout");
    }

    #[test]
    fn rejects_unsafe_names_non_zip_payloads_and_empty_payloads() {
        let valid_zip = valid_handoff_zip();
        assert!(validate_handoff("..\\outside.zip", &valid_zip).is_err());
        assert!(validate_handoff("handoff.json", &valid_zip).is_err());
        assert!(validate_handoff("handoff.zip", b"PK\x03\x04fixture").is_err());
        assert!(validate_handoff("handoff.zip", b"").is_err());
    }

    #[test]
    fn rejects_incomplete_and_wrong_entry_archives() {
        let mut truncated = valid_handoff_zip();
        truncated.truncate(truncated.len() - 12);
        assert!(validate_handoff("handoff.zip", &truncated).is_err());

        let mut wrong_entry = valid_handoff_zip();
        let name = b"engine-result.json";
        let replacement = b"engine-result.jsxx";
        let position = wrong_entry
            .windows(name.len())
            .position(|window| window == name)
            .expect("locate an archive member name");
        wrong_entry[position..position + name.len()].copy_from_slice(replacement);
        let central_position = wrong_entry
            .windows(name.len())
            .rposition(|window| window == name)
            .expect("locate the central-directory member name");
        wrong_entry[central_position..central_position + name.len()].copy_from_slice(replacement);
        assert!(validate_handoff("handoff.zip", &wrong_entry).is_err());
    }

    #[test]
    fn the_shared_atomic_writer_creates_the_requested_zip() {
        use std::fs;
        use std::sync::atomic::{AtomicU64, Ordering};

        static TEST_SEQUENCE: AtomicU64 = AtomicU64::new(0);
        let directory = std::env::temp_dir().join(format!(
            "averyn-lattice-handoff-save-{}-{}",
            std::process::id(),
            TEST_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&directory).expect("create isolated handoff test directory");
        let path = directory.join("handoff.zip");
        let bytes = valid_handoff_zip();

        validate_handoff("handoff.zip", &bytes).expect("validate fixture ZIP structure");
        crate::project_save::write_bytes_atomically(&path, &bytes)
            .expect("write handoff atomically");

        assert_eq!(fs::read(&path).expect("read saved handoff"), bytes);
        assert_eq!(
            fs::read_dir(&directory)
                .expect("list handoff directory")
                .count(),
            1
        );
        fs::remove_dir_all(directory).expect("remove isolated handoff test directory");
    }
}
