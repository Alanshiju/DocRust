use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OfficeConverter {
    ManagedLibreOffice(String),
    SystemLibreOffice(String),
    WordCom,
    None,
}

#[derive(Clone, Serialize)]
pub struct OfficeEngineStatus {
    pub installed: bool,
    pub source: String,
}

#[derive(Clone, Serialize)]
struct EngineProgressPayload {
    stage: String,
    percent: u8,
    message: String,
}

static CONVERTER_CACHE: Mutex<Option<OfficeConverter>> = Mutex::new(None);
static INSTALL_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

fn fnv1a_hash(input: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn cache_dir() -> PathBuf {
    std::env::temp_dir().join("docrust_cache")
}

fn normalize_win_path(p: &Path) -> PathBuf {
    let canon = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = canon.to_string_lossy();
    PathBuf::from(s.strip_prefix(r"\\?\").unwrap_or(&s))
}

pub fn managed_engine_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(|base| PathBuf::from(base).join("DocRust").join("office-engine"))
}

pub fn managed_soffice_path() -> Option<PathBuf> {
    managed_engine_dir().map(|dir| dir.join("program").join("soffice.exe"))
}

#[cfg(target_os = "windows")]
fn probe_converter() -> OfficeConverter {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    // 1. DocRust's private managed folder: %LOCALAPPDATA%\DocRust\office-engine\program\soffice.exe
    if let Some(managed_exe) = managed_soffice_path() {
        if managed_exe.exists() {
            return OfficeConverter::ManagedLibreOffice(managed_exe.to_string_lossy().to_string());
        }
    }

    // 2. Standard Windows LibreOffice install paths or PATH
    let candidates = [
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
    ];
    for bin in candidates {
        if Path::new(bin).exists() {
            return OfficeConverter::SystemLibreOffice(bin.to_string());
        }
    }
    let has_soffice_in_path = Command::new("where")
        .arg("soffice")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if has_soffice_in_path {
        return OfficeConverter::SystemLibreOffice("soffice".to_string());
    }

    // 3. Fallback to Microsoft Word COM registration if present
    let has_word = Command::new("reg")
        .args(["query", r"HKCR\Word.Application"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if has_word {
        return OfficeConverter::WordCom;
    }

    OfficeConverter::None
}

#[cfg(not(target_os = "windows"))]
fn probe_converter() -> OfficeConverter {
    OfficeConverter::None
}

pub fn detect_converter(force_refresh: bool) -> OfficeConverter {
    let mut guard = CONVERTER_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if force_refresh || guard.is_none() {
        *guard = Some(probe_converter());
    }
    guard.clone().unwrap_or(OfficeConverter::None)
}

#[tauri::command]
pub fn get_office_engine_status() -> OfficeEngineStatus {
    match detect_converter(false) {
        OfficeConverter::ManagedLibreOffice(_) => OfficeEngineStatus {
            installed: true,
            source: "managed".to_string(),
        },
        OfficeConverter::SystemLibreOffice(_) => OfficeEngineStatus {
            installed: true,
            source: "system".to_string(),
        },
        OfficeConverter::WordCom => OfficeEngineStatus {
            installed: true,
            source: "word".to_string(),
        },
        OfficeConverter::None => OfficeEngineStatus {
            installed: false,
            source: "none".to_string(),
        },
    }
}

fn emit_progress(app: &AppHandle, stage: &str, percent: u8, message: &str) {
    let _ = app.emit(
        "office-engine-progress",
        EngineProgressPayload {
            stage: stage.to_string(),
            percent,
            message: message.to_string(),
        },
    );
}

#[cfg(target_os = "windows")]
fn resolve_latest_libreoffice_msi_url() -> String {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    const FALLBACK_URL: &str = "https://download.documentfoundation.org/libreoffice/stable/26.8.3/win/x86_64/LibreOffice_26.8.3_Win_x86-64.msi";

    let Ok(index_out) = Command::new("curl.exe")
        .args([
            "-fsSL",
            "--connect-timeout",
            "10",
            "https://download.documentfoundation.org/libreoffice/stable/",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return FALLBACK_URL.to_string();
    };
    if !index_out.status.success() {
        return FALLBACK_URL.to_string();
    }

    let html = String::from_utf8_lossy(&index_out.stdout);
    let mut versions: Vec<(Vec<u32>, String)> = Vec::new();
    let marker = "href=\"";
    let mut rest = html.as_ref();
    while let Some(pos) = rest.find(marker) {
        let after = &rest[pos + marker.len()..];
        let Some(end) = after.find('"') else {
            break;
        };
        let href = &after[..end];
        let trimmed = href.trim_end_matches('/');
        let parts: Vec<&str> = trimmed.split('.').collect();
        if parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit())) {
            let nums: Vec<u32> = parts.iter().filter_map(|p| p.parse::<u32>().ok()).collect();
            if nums.len() == 3 {
                versions.push((nums, trimmed.to_string()));
            }
        }
        rest = &after[end..];
    }

    versions.sort_by(|a, b| a.0.cmp(&b.0));
    let Some((_, latest_ver)) = versions.last() else {
        return FALLBACK_URL.to_string();
    };

    let dir_url = format!(
        "https://download.documentfoundation.org/libreoffice/stable/{latest_ver}/win/x86_64/"
    );
    if let Ok(dir_out) = Command::new("curl.exe")
        .args(["-fsSL", "--connect-timeout", "10", &dir_url])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        if dir_out.status.success() {
            let dir_html = String::from_utf8_lossy(&dir_out.stdout);
            let expected = format!("LibreOffice_{latest_ver}_Win_x86-64.msi");
            if dir_html.contains(&expected) {
                return format!("{dir_url}{expected}");
            }
        }
    }

    format!("{dir_url}LibreOffice_{latest_ver}_Win_x86-64.msi")
}

#[cfg(target_os = "windows")]
fn query_remote_content_length(url: &str) -> Option<u64> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let out = Command::new("curl.exe")
        .args(["-fsSLI", "--connect-timeout", "10", url])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let headers = String::from_utf8_lossy(&out.stdout);
    let mut len: Option<u64> = None;
    for line in headers.lines() {
        let lower = line.to_ascii_lowercase();
        if let Some(val) = lower.strip_prefix("content-length:") {
            if let Ok(parsed) = val.trim().parse::<u64>() {
                len = Some(parsed);
            }
        }
    }
    len
}

struct ResetInstallingGuard;
impl Drop for ResetInstallingGuard {
    fn drop(&mut self) {
        INSTALL_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
pub async fn install_office_engine(app: AppHandle) -> Result<(), String> {
    if INSTALL_IN_PROGRESS.swap(true, Ordering::SeqCst) {
        return Err("Office engine installation is already in progress.".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = ResetInstallingGuard;

        #[cfg(not(target_os = "windows"))]
        {
            let _ = app;
            Err("Office engine auto-install is only supported on Windows.".to_string())
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            use std::process::Command;
            const CREATE_NO_WINDOW: u32 = 0x08000000;

            let Some(engine_dir) = managed_engine_dir() else {
                return Err("Could not resolve %LOCALAPPDATA% directory.".to_string());
            };
            let Some(soffice_exe) = managed_soffice_path() else {
                return Err("Could not resolve managed soffice.exe path.".to_string());
            };

            if soffice_exe.exists() {
                let _ = detect_converter(true);
                emit_progress(&app, "ready", 100, "Office Print Layout engine is ready.");
                return Ok(());
            }

            emit_progress(&app, "resolving", 2, "Locating latest LibreOffice release...");
            let msi_url = resolve_latest_libreoffice_msi_url();
            let total_bytes = query_remote_content_length(&msi_url).unwrap_or(376_000_000);

            let tmp_msi = std::env::temp_dir().join("docrust_lo_setup.msi");
            let _ = std::fs::remove_file(&tmp_msi);

            emit_progress(&app, "downloading", 5, "Downloading Office Print Layout engine...");
            let mut child = Command::new("curl.exe")
                .args(["-fsSL", "--retry", "2", "-o"])
                .arg(&tmp_msi)
                .arg(&msi_url)
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Failed to start curl.exe: {e}"))?;

            loop {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        if !status.success() {
                            let _ = std::fs::remove_file(&tmp_msi);
                            return Err(format!("Download failed (curl exited with {status})."));
                        }
                        break;
                    }
                    Ok(None) => {
                        let downloaded = std::fs::metadata(&tmp_msi).map(|m| m.len()).unwrap_or(0);
                        let frac = (downloaded as f64 / total_bytes.max(1) as f64).clamp(0.0, 1.0);
                        let pct = (5.0 + frac * 75.0).round() as u8;
                        let mb_done = downloaded as f64 / (1024.0 * 1024.0);
                        let mb_total = total_bytes as f64 / (1024.0 * 1024.0);
                        emit_progress(
                            &app,
                            "downloading",
                            pct.min(80),
                            &format!("Downloading engine... {mb_done:.0} / {mb_total:.0} MB"),
                        );
                        std::thread::sleep(Duration::from_millis(350));
                    }
                    Err(e) => {
                        let _ = std::fs::remove_file(&tmp_msi);
                        return Err(format!("Failed monitoring download: {e}"));
                    }
                }
            }

            std::fs::create_dir_all(&engine_dir)
                .map_err(|e| format!("Failed creating engine directory: {e}"))?;

            emit_progress(
                &app,
                "extracting",
                85,
                "Unpacking private Print Layout engine (no admin required)...",
            );

            let target_arg = format!("TARGETDIR={}", engine_dir.to_string_lossy());
            let extract_out = Command::new("msiexec")
                .arg("/a")
                .arg(&tmp_msi)
                .arg("/qn")
                .arg(&target_arg)
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("Failed to invoke msiexec: {e}"))?;

            let _ = std::fs::remove_file(&tmp_msi);

            if !extract_out.status.success() || !soffice_exe.exists() {
                return Err(format!(
                    "msiexec unpack failed (status {}).",
                    extract_out.status
                ));
            }

            emit_progress(&app, "finalizing", 98, "Activating Print Layout engine...");
            let _ = detect_converter(true);
            emit_progress(&app, "ready", 100, "Print Layout engine ready!");
            Ok(())
        }
    })
    .await
    .map_err(|e| format!("Engine installation task panicked: {e}"))?
}

fn ps_single_quote(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\'', "''");
    format!("'{s}'")
}

#[cfg(target_os = "windows")]
fn try_word_com_convert(in_path: &Path, out_path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let ps_in = ps_single_quote(in_path);
    let ps_out = ps_single_quote(out_path);

    let ps_script = format!(
        r#"
$inPath = {ps_in}
$outPath = {ps_out}
$word = $null
$doc = $null
try {{
    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $doc = $word.Documents.Open($inPath, $false, $true)
    $doc.ExportAsFixedFormat($outPath, 17)
}} finally {{
    if ($doc -ne $null) {{ try {{ $doc.Close($false) }} catch {{}} }}
    if ($word -ne $null) {{ try {{ $word.Quit() }} catch {{}} }}
}}
"#
    );

    let output = Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &ps_script,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("PowerShell launch failed: {e}"))?;

    if output.status.success()
        && out_path.exists()
        && std::fs::metadata(out_path).map(|m| m.len() > 0).unwrap_or(false)
    {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            format!("Word COM exited with status {}", output.status)
        } else {
            format!("Word COM failed: {stderr}")
        })
    }
}

#[cfg(target_os = "windows")]
fn try_libreoffice_convert(
    bin: &str,
    in_path: &Path,
    out_path: &Path,
    work_dir: &Path,
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let stem = in_path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Invalid document filename".to_string())?;
    let expected_pdf = work_dir.join(format!("{stem}.pdf"));

    let profile_dir = work_dir.join("profile");
    let _ = std::fs::create_dir_all(&profile_dir);
    let profile_url = format!(
        "-env:UserInstallation=file:///{}",
        profile_dir.to_string_lossy().replace('\\', "/")
    );

    let output = Command::new(bin)
        .args([
            "--headless",
            "--nologo",
            "--nodefault",
            "--norestore",
            "--nolockcheck",
            "--nofirststartwizard",
            &profile_url,
            "--convert-to",
            "pdf",
            "--outdir",
        ])
        .arg(work_dir)
        .arg(in_path)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("LibreOffice ({bin}) error: {e}"))?;

    if output.status.success() && expected_pdf.exists() {
        std::fs::copy(&expected_pdf, out_path)
            .map_err(|e| format!("Failed copying LibreOffice PDF: {e}"))?;
        let _ = std::fs::remove_file(&expected_pdf);
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(format!(
            "LibreOffice ({bin}) exited {}: {stderr}",
            output.status
        ))
    }
}

#[tauri::command]
pub fn convert_office_to_pdf_bytes(path: String) -> Result<Vec<u8>, String> {
    let converter = detect_converter(false);
    if matches!(converter, OfficeConverter::None) {
        return Err("no_converter".to_string());
    }

    let raw_in_path = PathBuf::from(&path);
    if !raw_in_path.exists() {
        return Err(format!("File not found: {}", path));
    }
    let in_path = normalize_win_path(&raw_in_path);
    let ext_lower = in_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    // Word COM only converts Word documents, not PPTX
    if matches!(converter, OfficeConverter::WordCom) && ext_lower != "docx" && ext_lower != "doc" {
        return Err("no_converter".to_string());
    }

    let meta = std::fs::metadata(&in_path)
        .map_err(|e| format!("Failed to read file metadata: {e}"))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let key = format!("{}|{}|{}", in_path.to_string_lossy(), modified_ms, meta.len());
    let hash = fnv1a_hash(&key);

    let raw_cache_dir = cache_dir();
    std::fs::create_dir_all(&raw_cache_dir)
        .map_err(|e| format!("Failed to create cache dir: {e}"))?;
    let norm_cache_dir = normalize_win_path(&raw_cache_dir);
    let cache_path = norm_cache_dir.join(format!("{hash:016x}.pdf"));

    if cache_path.exists() {
        if let Ok(bytes) = std::fs::read(&cache_path) {
            if !bytes.is_empty() {
                return Ok(bytes);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        let tmp_out = norm_cache_dir.join(format!("{hash:016x}.tmp.pdf"));
        let _ = std::fs::remove_file(&tmp_out);

        let converted = match converter {
            OfficeConverter::ManagedLibreOffice(bin) | OfficeConverter::SystemLibreOffice(bin) => {
                let lo_dir = norm_cache_dir.join(format!("lo_{hash:016x}"));
                let _ = std::fs::create_dir_all(&lo_dir);
                let lo_res = try_libreoffice_convert(&bin, &in_path, &tmp_out, &lo_dir);
                let _ = std::fs::remove_dir_all(&lo_dir);
                lo_res
            }
            OfficeConverter::WordCom => try_word_com_convert(&in_path, &tmp_out),
            OfficeConverter::None => Err("no_converter".to_string()),
        };

        if let Err(err) = converted {
            let _ = std::fs::remove_file(&tmp_out);
            eprintln!(
                "[office_convert] Print-layout conversion failed for '{}': {err}",
                path
            );
            return Err(err);
        }

        std::fs::rename(&tmp_out, &cache_path)
            .map_err(|e| format!("Failed to finalize cached PDF: {e}"))?;

        return std::fs::read(&cache_path)
            .map_err(|e| format!("Failed to read converted PDF: {e}"));
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("no_converter".to_string())
    }
}

#[tauri::command]
pub fn convert_docx_to_pdf_bytes(path: String) -> Result<Vec<u8>, String> {
    convert_office_to_pdf_bytes(path)
}
