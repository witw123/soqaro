use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::PathBuf;
use std::time::Duration;
use tauri::Url;
use uuid::Uuid;

use crate::url_guard::{resolve_and_verify_public_addrs, validate_public_https_url};

const MAX_CACHE_DOWNLOAD_BYTES: usize = 120 * 1024 * 1024;
const MAX_REDIRECT_HOPS: usize = 5;
const DEFAULT_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

fn validate_cache_file_prefix(prefix: &str) -> Result<&str, String> {
    let trimmed = prefix.trim();
    if trimmed.is_empty() || trimmed.len() > 180 {
        return Err("Invalid cache file prefix length".to_string());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Cache file prefix contains invalid characters".to_string());
    }
    Ok(trimmed)
}

fn infer_audio_extension(mime_type: Option<&str>) -> &'static str {
    let normalized = mime_type
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match normalized.as_str() {
        "audio/flac" => "flac",
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" | "audio/aac" | "video/mp4" => "m4a",
        "audio/ogg" => "ogg",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/webm" | "video/webm" => "webm",
        _ => "mp3",
    }
}

fn is_allowed_bilibili_loopback_url(url: &Url, allowed_port: Option<u16>) -> bool {
    let Some(port) = allowed_port else {
        return false;
    };
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(port)
        && url.path().starts_with("/bilibili/stream/")
}

fn build_pinned_client(url: &Url) -> Result<reqwest::Client, String> {
    let host = url
        .host_str()
        .ok_or_else(|| "Download URL missing host".to_string())?;
    let addrs = resolve_and_verify_public_addrs(url)?;
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(90))
        .user_agent(DEFAULT_USER_AGENT)
        .resolve_to_addrs(host, &addrs)
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

fn resolve_cache_audio_dir() -> Result<PathBuf, String> {
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let root = executable
        .parent()
        .ok_or_else(|| "Application directory unavailable".to_string())?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    Ok(root.join(".soqaro").join("cache").join("audio"))
}

/// Streams a direct upstream audio file (or the local Bilibili loopback proxy)
/// directly to `<app_root>/.soqaro/cache/audio/` without crossing WebView IPC
/// or Base64-encoding on the JS main thread.
pub async fn cache_audio_to_local_storage(
    url: String,
    file_prefix: String,
    mime_type: Option<String>,
    allowed_loopback_port: Option<u16>,
) -> Result<bool, String> {
    let safe_prefix = validate_cache_file_prefix(&file_prefix)?;

    let parsed_initial = Url::parse(url.trim()).map_err(|_| "Invalid download URL".to_string())?;
    let mut response = if is_allowed_bilibili_loopback_url(&parsed_initial, allowed_loopback_port) {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|e| format!("Failed to create loopback HTTP client: {e}"))?;
        client
            .get(parsed_initial.as_str())
            .send()
            .await
            .map_err(|e| format!("Loopback cache download failed: {e}"))?
    } else {
        let mut current_url = validate_public_https_url(&url)?;
        let mut final_res = None;
        for hop in 0..=MAX_REDIRECT_HOPS {
            let client = build_pinned_client(&current_url)?;
            let res = client
                .get(current_url.as_str())
                .send()
                .await
                .map_err(|e| format!("Direct download request failed: {e}"))?;

            if res.status().is_redirection() {
                if hop == MAX_REDIRECT_HOPS {
                    return Err("Too many redirects during direct download".to_string());
                }
                let location = res
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| "Redirect missing Location header".to_string())?;
                let resolved = current_url
                    .join(location)
                    .map_err(|_| "Invalid redirect Location URL".to_string())?;
                current_url = validate_public_https_url(resolved.as_str())?;
                continue;
            }

            final_res = Some(res);
            break;
        }
        final_res.ok_or_else(|| "Direct download received no response".to_string())?
    };

    if !response.status().is_success() {
        return Err(format!(
            "Download failed with status: {}",
            response.status()
        ));
    }

    if let Some(len) = response.content_length() {
        if len > MAX_CACHE_DOWNLOAD_BYTES as u64 {
            return Err("Download exceeds maximum allowed cache size".to_string());
        }
    }

    let header_mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let effective_mime = mime_type
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .or(header_mime.as_deref());
    let ext = infer_audio_extension(effective_mime);

    let cache_dir = resolve_cache_audio_dir()?;
    fs::create_dir_all(&cache_dir).map_err(|e| e.to_string())?;

    let final_name = format!("{safe_prefix}.{ext}");
    let target_path = cache_dir.join(&final_name);
    let temp_path = cache_dir.join(format!("{final_name}.writing-{}", Uuid::new_v4().simple()));

    let write_result: Result<usize, String> = async {
        let file = File::create(&temp_path).map_err(|e| e.to_string())?;
        let mut writer = BufWriter::new(file);
        let mut total_bytes: usize = 0;

        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| format!("Failed to read response body: {e}"))?
        {
            total_bytes = total_bytes.saturating_add(chunk.len());
            if total_bytes > MAX_CACHE_DOWNLOAD_BYTES {
                return Err("Download exceeds maximum allowed cache size".to_string());
            }
            writer.write_all(&chunk).map_err(|e| e.to_string())?;
        }

        writer.flush().map_err(|e| e.to_string())?;
        Ok(total_bytes)
    }
    .await;

    match write_result {
        Ok(total_bytes) if total_bytes > 0 => {
            if target_path.exists() {
                let _ = fs::remove_file(&target_path);
            }
            if let Err(err) = fs::rename(&temp_path, &target_path) {
                let _ = fs::remove_file(&temp_path);
                return Err(err.to_string());
            }
            Ok(true)
        }
        Ok(_) => {
            let _ = fs::remove_file(&temp_path);
            Ok(false)
        }
        Err(err) => {
            let _ = fs::remove_file(&temp_path);
            Err(err)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_cache_file_prefix_and_infers_extension() {
        assert!(validate_cache_file_prefix("netease_186016_exhigh").is_ok());
        assert!(validate_cache_file_prefix("bilibili_BV1xx_1234_high").is_ok());
        assert!(validate_cache_file_prefix("").is_err());
        assert!(validate_cache_file_prefix("../escape").is_err());
        assert!(validate_cache_file_prefix("sub/file").is_err());
        assert!(validate_cache_file_prefix("song.mp3").is_err());

        assert_eq!(infer_audio_extension(Some("audio/flac")), "flac");
        assert_eq!(infer_audio_extension(Some("audio/mp4; codecs=mp4a.40.2")), "m4a");
        assert_eq!(infer_audio_extension(Some("audio/ogg")), "ogg");
        assert_eq!(infer_audio_extension(Some("audio/mpeg")), "mp3");
        assert_eq!(infer_audio_extension(None), "mp3");
    }

    #[test]
    fn validates_loopback_proxy_url_strictly() {
        let valid = Url::parse("http://127.0.0.1:18421/bilibili/stream/abc").unwrap();
        let wrong_port = Url::parse("http://127.0.0.1:9999/bilibili/stream/abc").unwrap();
        let wrong_path = Url::parse("http://127.0.0.1:18421/other/abc").unwrap();

        assert!(is_allowed_bilibili_loopback_url(&valid, Some(18421)));
        assert!(!is_allowed_bilibili_loopback_url(&wrong_port, Some(18421)));
        assert!(!is_allowed_bilibili_loopback_url(&wrong_path, Some(18421)));
        assert!(!is_allowed_bilibili_loopback_url(&valid, None));
    }

    #[test]
    fn blocks_private_and_non_https_downloads_before_connect() {
        tauri::async_runtime::block_on(async {
            assert!(
                cache_audio_to_local_storage(
                    "http://example.com/a.mp3".to_string(),
                    "netease_1_exhigh".to_string(),
                    None,
                    None
                )
                .await
                .is_err()
            );
            assert!(
                cache_audio_to_local_storage(
                    "https://127.0.0.1/a.mp3".to_string(),
                    "netease_1_exhigh".to_string(),
                    None,
                    None
                )
                .await
                .is_err()
            );
            assert!(
                cache_audio_to_local_storage(
                    "https://169.254.169.254/latest".to_string(),
                    "netease_1_exhigh".to_string(),
                    None,
                    None
                )
                .await
                .is_err()
            );
            assert!(
                cache_audio_to_local_storage(
                    "file:///etc/passwd".to_string(),
                    "netease_1_exhigh".to_string(),
                    None,
                    None
                )
                .await
                .is_err()
            );
        });
    }
}
