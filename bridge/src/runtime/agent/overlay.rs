//! Temporary harness configuration in a single, exclusively leased profile.
//! Do not remove a file if it has been changed, replaced or linked elsewhere.
use super::{Result, os_failure};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub(super) struct Overlay {
    pub path: PathBuf,
    content: &'static [u8],
}

impl Overlay {
    pub fn create(root: &Path, instance: &str, pi: bool) -> Result<Self> {
        let (suffix, content): (&str, &[u8]) = if pi {
            (".mjs", include_bytes!("pi.mjs"))
        } else {
            (".yml", include_bytes!("omp.yml"))
        };

        // An unexpected exit may have bypassed Drop. Only consider our exact
        // file naming convention in this profile, without recursing.
        if let Ok(entries) = fs::read_dir(root) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                if let Some(id) = name
                    .to_str()
                    .and_then(|s| s.strip_prefix("ag_"))
                    .and_then(|s| s.strip_suffix(suffix))
                    && id.len() == 32
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                {
                    remove_unchanged(&entry.path(), content);
                }
            }
        }
        let path = root.join(format!("{instance}{suffix}"));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&path)
            .map_err(os_failure("Cannot create the harness overlay"))?;
        if let Err(e) = file.write_all(content) {
            drop(file);
            let _ = fs::remove_file(&path);
            return Err(os_failure("Cannot write the harness overlay")(e));
        }
        Ok(Self { path, content })
    }
}

fn remove_unchanged(path: &Path, content: &[u8]) {
    if fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() == content.len() as u64)
        && fs::read(path).is_ok_and(|value| value == content)
    {
        let _ = fs::remove_file(path);
    }
}

impl Drop for Overlay {
    fn drop(&mut self) {
        remove_unchanged(&self.path, self.content);
    }
}
