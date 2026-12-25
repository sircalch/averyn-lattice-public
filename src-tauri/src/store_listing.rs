//! Partial listing of a local record store (contract "averyn.store-listing/1").
//!
//! One damaged record must not prevent the valid records from being listed, and it must never be presented as valid. A failure
//! of the store as a whole (its folder cannot be inspected, it is a link, its entries cannot be enumerated) is a global error and
//! is returned as an error. Nothing here modifies, moves, deletes or re-serialises a file: listing is read-only.
//!
//! Each rejected record carries a category and a fixed, safe reason. The file is named only by its identifier when that identifier
//! is well formed; otherwise it is shown as an unnamed entry. No full private path is ever returned.

use serde_json::{Value, json};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

pub const LISTING_SCHEMA: &str = "averyn.store-listing/1";

/// Why one record was rejected. The variants are the categories shown to the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Category {
    InvalidJson,
    UnknownSchema,
    MissingRequiredField,
    StructurallyInvalid,
    IdentifierMismatch,
    IntegrityMismatch,
    UnreadableFile,
    UnsafeLink,
    TooLarge,
    DuplicateContent,
    UnexpectedFileName,
}

impl Category {
    pub fn code(self) -> &'static str {
        match self {
            Category::InvalidJson => "invalid_json",
            Category::UnknownSchema => "unknown_schema",
            Category::MissingRequiredField => "missing_required_field",
            Category::StructurallyInvalid => "structurally_invalid",
            Category::IdentifierMismatch => "identifier_mismatch",
            Category::IntegrityMismatch => "integrity_mismatch",
            Category::UnreadableFile => "unreadable_file",
            Category::UnsafeLink => "unsafe_link",
            Category::TooLarge => "too_large",
            Category::DuplicateContent => "duplicate_content",
            Category::UnexpectedFileName => "unexpected_file_name",
        }
    }

    /// The fixed reason shown to the user. It never contains a path or any text from the record.
    pub fn reason(self) -> &'static str {
        match self {
            Category::InvalidJson => "The file is not valid JSON (it may be truncated or damaged).",
            Category::UnknownSchema => "The file has a schema this version does not recognise.",
            Category::MissingRequiredField => "A required field is missing or has the wrong type.",
            Category::StructurallyInvalid => {
                "The record does not match the structure this store requires."
            }
            Category::IdentifierMismatch => {
                "The identifier inside the file does not match the file name."
            }
            Category::IntegrityMismatch => {
                "The recorded integrity information does not match the content."
            }
            Category::UnreadableFile => "The file could not be opened or read.",
            Category::UnsafeLink => "The entry is a link or redirection and is refused.",
            Category::TooLarge => "The file exceeds the size limit of this store.",
            Category::DuplicateContent => {
                "The same content is already listed under another identifier; this copy is not listed."
            }
            Category::UnexpectedFileName => "The file name is not a valid record identifier.",
        }
    }
}

/// Classifies a validator's message. The messages come from this crate's own validators and are pinned by tests in each store.
pub fn classify_message(message: &str) -> Category {
    // Integrity is tested before identifiers: "identifier does not match its recorded hash" is an integrity failure.
    if message.contains("unsupported schema") {
        Category::UnknownSchema
    } else if message.contains("altered") || message.contains("hash") {
        Category::IntegrityMismatch
    } else if message.contains("identifier does not match") {
        Category::IdentifierMismatch
    } else if message.contains("must be text")
        || message.contains("must name")
        || message.contains("missing")
    {
        Category::MissingRequiredField
    } else {
        Category::StructurallyInvalid
    }
}

/// A file name that is safe to show: an identifier-like name. Anything else is shown as an unnamed entry.
pub fn safe_label(stem: &str) -> String {
    let well_formed = !stem.is_empty()
        && stem.len() <= 64
        && stem.bytes().all(|byte| {
            byte.is_ascii_lowercase()
                || byte.is_ascii_digit()
                || byte == b'-'
                || byte == b'_'
                || byte == b'.'
        });
    if well_formed {
        stem.to_owned()
    } else {
        "(unnamed entry)".to_owned()
    }
}

/// The result of listing one store: the valid records and the rejected entries, each with its category.
#[derive(Debug, Default)]
pub struct Listing {
    pub records: Vec<Value>,
    pub rejected: Vec<Rejection>,
}

#[derive(Debug)]
pub struct Rejection {
    pub file: String,
    pub category: Category,
}

impl Listing {
    /// The contract the frontend reads. `status` is "partial" whenever anything was rejected.
    pub fn into_value(self) -> Value {
        let status = if self.rejected.is_empty() {
            "complete"
        } else {
            "partial"
        };
        json!({
            "schema": LISTING_SCHEMA,
            "status": status,
            "counts": { "valid": self.records.len(), "rejected": self.rejected.len() },
            "records": self.records,
            "rejected": self.rejected.iter().map(|r| json!({
                "file": r.file,
                "category": r.category.code(),
                "reason": r.category.reason(),
            })).collect::<Vec<_>>(),
        })
    }
}

#[cfg(windows)]
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;

/// True for symbolic links, junctions and any other reparse point.
pub fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_type().is_symlink() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// Reads one record file under the limit. Links and non-regular entries are refused before the file is opened; a file over the
/// limit is refused before it is read. Returns a record-level category, never a global error.
pub fn read_record_file(path: &Path, limit: u64) -> Result<Vec<u8>, Category> {
    let meta = fs::symlink_metadata(path).map_err(|_| Category::UnreadableFile)?;
    if is_link(&meta) {
        return Err(Category::UnsafeLink);
    }
    if !meta.is_file() {
        return Err(Category::UnreadableFile);
    }
    if meta.len() > limit {
        return Err(Category::TooLarge);
    }
    let mut file = File::open(path).map_err(|_| Category::UnreadableFile)?;
    let mut bytes = Vec::new();
    file.by_ref()
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Category::UnreadableFile)?;
    if bytes.len() as u64 > limit {
        return Err(Category::TooLarge);
    }
    Ok(bytes)
}

/// Global check of the store folder. A missing folder is an empty store; anything else that is not a plain folder is a global error.
pub fn check_store_folder(directory: &Path, label: &str) -> Result<bool, String> {
    match fs::symlink_metadata(directory) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(format!("{label} could not be inspected.")),
        Ok(meta) => {
            if is_link(&meta) {
                Err(format!("{label} is a link or redirection and is refused."))
            } else if !meta.is_dir() {
                Err(format!("{label} is not a folder."))
            } else {
                Ok(true)
            }
        }
    }
}

/// Key under which two records of one store count as duplicates.
pub type DuplicateKey<'a> = &'a dyn Fn(&Value) -> Option<String>;

/// Lists one store. `read` validates one record by its identifier (the file name without extension) and returns the record or a
/// category. `duplicate_key`, when given, detects two valid records with the same content key; the later identifier is rejected.
/// Global failures (folder inaccessible, enumeration failure) are returned as `Err`.
pub fn list_store<R>(
    directory: &Path,
    label: &str,
    read: R,
    duplicate_key: Option<DuplicateKey<'_>>,
) -> Result<Listing, String>
where
    R: Fn(&str) -> Result<Value, Category>,
{
    if !check_store_folder(directory, label)? {
        return Ok(Listing::default());
    }
    let entries = fs::read_dir(directory).map_err(|_| format!("{label} could not be opened."))?;
    let mut stems = Vec::new();
    let mut listing = Listing::default();
    for entry in entries {
        let entry = entry.map_err(|_| format!("{label} could not be read."))?;
        let path = entry.path();
        if path.extension().is_none_or(|extension| extension != "json") {
            continue;
        }
        match path.file_stem().and_then(|stem| stem.to_str()) {
            Some(stem) => stems.push(stem.to_owned()),
            None => listing.rejected.push(Rejection {
                file: "(unnamed entry)".to_owned(),
                category: Category::UnexpectedFileName,
            }),
        }
    }
    // A fixed order, so that the same store always lists the same way.
    stems.sort();
    let mut seen_keys = HashSet::new();
    for stem in stems {
        let label_name = safe_label(&stem);
        match read(&stem) {
            Ok(record) => {
                if let Some(key_of) = duplicate_key
                    && let Some(key) = key_of(&record)
                    && !seen_keys.insert(key)
                {
                    listing.rejected.push(Rejection {
                        file: label_name,
                        category: Category::DuplicateContent,
                    });
                    continue;
                }
                listing.records.push(record);
            }
            Err(category) => listing.rejected.push(Rejection {
                file: label_name,
                category,
            }),
        }
    }
    Ok(listing)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validator_messages_are_classified_by_their_meaning() {
        assert_eq!(
            classify_message("Material record has an unsupported schema."),
            Category::UnknownSchema
        );
        assert_eq!(
            classify_message("Saved plan identifier does not match its file."),
            Category::IdentifierMismatch
        );
        assert_eq!(
            classify_message(
                "Material identity hash does not match its key; the record was altered."
            ),
            Category::IntegrityMismatch
        );
        assert_eq!(
            classify_message("A stored import's identifier does not match its recorded hash."),
            Category::IntegrityMismatch
        );
        assert_eq!(
            classify_message("Material record field 'formula' must be text."),
            Category::MissingRequiredField
        );
        assert_eq!(
            classify_message("Plan must name its material."),
            Category::MissingRequiredField
        );
        assert_eq!(
            classify_message("Material atom count does not match its sites."),
            Category::StructurallyInvalid
        );
    }

    #[test]
    fn a_name_with_separators_or_drive_letters_is_never_shown() {
        assert_eq!(safe_label("mat-ok-1"), "mat-ok-1");
        assert_eq!(safe_label("C:\\Users\\Jane\\x"), "(unnamed entry)");
        assert_eq!(safe_label("..\\..\\secret"), "(unnamed entry)");
        assert_eq!(safe_label(""), "(unnamed entry)");
    }

    #[test]
    fn reasons_never_contain_a_path_or_record_text() {
        for category in [
            Category::InvalidJson,
            Category::UnreadableFile,
            Category::UnsafeLink,
            Category::TooLarge,
        ] {
            let reason = category.reason();
            assert!(
                !reason.contains('\\') && !reason.contains('/') && !reason.contains(':'),
                "{reason}"
            );
        }
    }
}
