use reqwest::header::{ACCEPT_ENCODING, COOKIE, RANGE, REFERER, SET_COOKIE, USER_AGENT};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::RwLock;

use crate::bilibili_proxy::{is_allowed_cdn_host, BilibiliProxyState};
use crate::bilibili_wbi::{
    fetch_mixin_key, should_refresh_wbi, sign_parameters, BILIBILI_DESKTOP_UA, BILIBILI_REFERER,
    WBI_CACHE_TTL,
};

const HOME_URL: &str = "https://www.bilibili.com/";
const SPI_URL: &str = "https://api.bilibili.com/x/frontend/finger/spi";
const VIEW_URL: &str = "https://api.bilibili.com/x/web-interface/wbi/view";
const PLAYURL_URL: &str = "https://api.bilibili.com/x/player/wbi/playurl";
const AUDIO_PROBE_RANGE: &str = "bytes=0-4095";
const AAC_AUDIO_IDS: [i64; 3] = [30280, 30232, 30216];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BilibiliAudioQuality {
    Highest,
    High,
    Standard,
}

impl BilibiliAudioQuality {
    pub fn from_optional_str(value: Option<&str>) -> Self {
        match value.map(str::trim).unwrap_or("") {
            "standard" | "64k" => Self::Standard,
            "high" | "132k" => Self::High,
            _ => Self::Highest,
        }
    }

    pub fn candidates(self) -> [i64; 3] {
        match self {
            Self::Highest => AAC_AUDIO_IDS,
            Self::High => [30232, 30216, 30280],
            Self::Standard => [30216, 30232, 30280],
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedBilibiliAudio {
    pub stream_url: String,
    pub audio_id: Option<i64>,
    pub mime_type: String,
    pub muxed_preview: bool,
    pub cid: u64,
}

#[derive(Clone)]
struct GuestIdentity {
    cookies: BTreeMap<String, String>,
}

impl GuestIdentity {
    fn cookie_header(&self) -> String {
        self.cookies
            .iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; ")
    }
}

#[derive(Clone)]
struct CachedWbiKey {
    mixin_key: String,
    fetched_at: Instant,
}

pub struct BilibiliPlaybackRuntime {
    client: reqwest::Client,
    guest_identity: RwLock<Option<GuestIdentity>>,
    wbi_cache: RwLock<Option<CachedWbiKey>>,
    proxy_state: BilibiliProxyState,
    proxy_port: u16,
}

impl BilibiliPlaybackRuntime {
    pub fn new(proxy_state: BilibiliProxyState, proxy_port: u16) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(30))
            .redirect(Policy::none())
            .build()
            .map_err(|error| format!("failed to build Bilibili guest client: {error}"))?;
        Ok(Self {
            client,
            guest_identity: RwLock::new(None),
            wbi_cache: RwLock::new(None),
            proxy_state,
            proxy_port,
        })
    }

    pub fn proxy_port(&self) -> u16 {
        self.proxy_port
    }

    pub async fn prepare_audio(
        &self,
        bvid: &str,
        cid: Option<u64>,
        quality: BilibiliAudioQuality,
    ) -> Result<PreparedBilibiliAudio, String> {
        let bvid = bvid.trim();
        if !is_valid_bvid(bvid) {
            return Err(format!("invalid Bilibili BV ID: {bvid}"));
        }

        let guest = self.guest_identity(false).await?;
        let cookie_header = guest.cookie_header();
        let mixin_key = self.wbi_key(&cookie_header, false).await?;

        let target_cid = match cid {
            Some(value) if value > 0 => value,
            _ => self.fetch_first_cid(bvid, &cookie_header, &mixin_key).await?,
        };

        let playurl = self
            .fetch_playurl_with_refresh(bvid, target_cid, &cookie_header, &mixin_key)
            .await?;

        let (working_url, muxed_preview, audio_id, mime_type) =
            match select_audio(playurl.data.as_ref(), quality) {
                Ok(audio) => {
                    let working = first_working_audio_url(&self.client, audio).await?;
                    (
                        normalize_url(working),
                        false,
                        Some(audio.id),
                        "audio/mp4".to_owned(),
                    )
                }
                Err(audio_error) => match select_muxed_durl(playurl.data.as_ref()) {
                    Ok(durl) => {
                        let working = first_working_muxed_url(&self.client, durl).await?;
                        (working, true, None, "video/mp4".to_owned())
                    }
                    Err(durl_error) => {
                        return Err(format!(
                            "{audio_error}; durl fallback unavailable: {durl_error}"
                        ));
                    }
                },
            };

        let token = self.proxy_state.register_remote_url(&working_url).await?;
        Ok(PreparedBilibiliAudio {
            stream_url: format!("http://127.0.0.1:{}/bilibili/stream/{token}", self.proxy_port),
            audio_id,
            mime_type,
            muxed_preview,
            cid: target_cid,
        })
    }

    async fn guest_identity(&self, force_refresh: bool) -> Result<GuestIdentity, String> {
        if !force_refresh {
            if let Some(identity) = self.guest_identity.read().await.as_ref().cloned() {
                return Ok(identity);
            }
        }
        let identity = issue_guest_identity(&self.client).await?;
        *self.guest_identity.write().await = Some(identity.clone());
        Ok(identity)
    }

    async fn wbi_key(&self, cookie_header: &str, force_refresh: bool) -> Result<String, String> {
        if !force_refresh {
            if let Some(cached) = self.wbi_cache.read().await.as_ref() {
                if cached.fetched_at.elapsed() < WBI_CACHE_TTL {
                    return Ok(cached.mixin_key.clone());
                }
            }
        }
        let mixin_key = fetch_mixin_key(&self.client, Some(cookie_header)).await?;
        *self.wbi_cache.write().await = Some(CachedWbiKey {
            mixin_key: mixin_key.clone(),
            fetched_at: Instant::now(),
        });
        Ok(mixin_key)
    }

    async fn fetch_first_cid(
        &self,
        bvid: &str,
        cookie_header: &str,
        mixin_key: &str,
    ) -> Result<u64, String> {
        match fetch_view_once(&self.client, bvid, cookie_header, mixin_key).await {
            Ok(cid) => Ok(cid),
            Err(AttemptError::RefreshWbi(_)) => {
                let refreshed = self.wbi_key(cookie_header, true).await?;
                fetch_view_once(&self.client, bvid, cookie_header, &refreshed)
                    .await
                    .map_err(AttemptError::into_message)
            }
            Err(AttemptError::WafBlocked(_)) => {
                let fresh_guest = self.guest_identity(true).await?;
                let fresh_cookie = fresh_guest.cookie_header();
                let refreshed = self.wbi_key(&fresh_cookie, true).await?;
                fetch_view_once(&self.client, bvid, &fresh_cookie, &refreshed)
                    .await
                    .map_err(AttemptError::into_message)
            }
            Err(AttemptError::Fatal(message)) => Err(message),
        }
    }

    async fn fetch_playurl_with_refresh(
        &self,
        bvid: &str,
        cid: u64,
        cookie_header: &str,
        mixin_key: &str,
    ) -> Result<PlayurlEnvelope, String> {
        match fetch_playurl_once(&self.client, bvid, cid, cookie_header, mixin_key).await {
            Ok(envelope) => Ok(envelope),
            Err(AttemptError::RefreshWbi(_)) => {
                let refreshed = self.wbi_key(cookie_header, true).await?;
                fetch_playurl_once(&self.client, bvid, cid, cookie_header, &refreshed)
                    .await
                    .map_err(AttemptError::into_message)
            }
            Err(AttemptError::WafBlocked(_)) => {
                let fresh_guest = self.guest_identity(true).await?;
                let fresh_cookie = fresh_guest.cookie_header();
                let refreshed = self.wbi_key(&fresh_cookie, true).await?;
                fetch_playurl_once(&self.client, bvid, cid, &fresh_cookie, &refreshed)
                    .await
                    .map_err(AttemptError::into_message)
            }
            Err(AttemptError::Fatal(message)) => Err(message),
        }
    }
}

enum AttemptError {
    RefreshWbi(String),
    WafBlocked(String),
    Fatal(String),
}

impl AttemptError {
    fn into_message(self) -> String {
        match self {
            Self::RefreshWbi(msg) | Self::WafBlocked(msg) | Self::Fatal(msg) => msg,
        }
    }
}

fn is_valid_bvid(bvid: &str) -> bool {
    let bytes = bvid.as_bytes();
    bytes.len() == 12
        && bytes[0] == b'B'
        && bytes[1] == b'V'
        && bytes[2..].iter().all(|ch| ch.is_ascii_alphanumeric())
}

fn unix_timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn normalize_url(url: &str) -> String {
    let trimmed = url.trim();
    if let Some(rest) = trimmed.strip_prefix("//") {
        format!("https://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        trimmed.to_owned()
    }
}

fn parse_set_cookie(value: &str) -> Option<(String, String)> {
    let first = value.split(';').next()?;
    let (name, value) = first.split_once('=')?;
    let name = name.trim();
    let value = value.trim();
    if name.is_empty() || value.is_empty() {
        return None;
    }
    Some((name.to_owned(), value.to_owned()))
}

async fn issue_guest_identity(client: &reqwest::Client) -> Result<GuestIdentity, String> {
    let mut cookies = BTreeMap::new();
    let home_res = client
        .get(HOME_URL)
        .header(ACCEPT_ENCODING, "identity")
        .header(USER_AGENT, BILIBILI_DESKTOP_UA)
        .header(REFERER, BILIBILI_REFERER)
        .send()
        .await
        .map_err(|error| format!("failed to request Bilibili homepage: {error}"))?;
    if home_res.status().as_u16() == 412 {
        return Err("Bilibili homepage returned HTTP 412 while issuing guest buvid".to_owned());
    }
    for header in home_res.headers().get_all(SET_COOKIE) {
        if let Ok(text) = header.to_str() {
            if let Some((name, value)) = parse_set_cookie(text) {
                if matches!(name.as_str(), "buvid3" | "buvid4" | "b_nut") {
                    cookies.insert(name, value);
                }
            }
        }
    }

    if !cookies.contains_key("buvid3") || !cookies.contains_key("buvid4") {
        let mut spi_req = client
            .get(SPI_URL)
            .header(ACCEPT_ENCODING, "identity")
            .header(USER_AGENT, BILIBILI_DESKTOP_UA)
            .header(REFERER, BILIBILI_REFERER);
        if !cookies.is_empty() {
            let existing_header = cookies
                .iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
                .join("; ");
            spi_req = spi_req.header(COOKIE, existing_header);
        }
        let spi_res = spi_req
            .send()
            .await
            .map_err(|error| format!("failed to request Bilibili SPI buvid: {error}"))?;
        if spi_res.status().as_u16() == 412 {
            return Err("Bilibili SPI returned HTTP 412 while issuing buvid".to_owned());
        }
        let envelope: SpiEnvelope = spi_res
            .json()
            .await
            .map_err(|error| format!("invalid Bilibili SPI response: {error}"))?;
        if envelope.code != 0 {
            return Err(format!(
                "Bilibili SPI failed with code {}: {}",
                envelope.code, envelope.message
            ));
        }
        if !envelope.data.b_3.is_empty() {
            cookies.entry("buvid3".to_owned()).or_insert(envelope.data.b_3);
        }
        if !envelope.data.b_4.is_empty() {
            cookies.entry("buvid4".to_owned()).or_insert(envelope.data.b_4);
        }
    }

    if !cookies.contains_key("buvid3") {
        return Err("Bilibili did not issue buvid3 from homepage or SPI".to_owned());
    }
    Ok(GuestIdentity { cookies })
}

async fn fetch_view_once(
    client: &reqwest::Client,
    bvid: &str,
    cookie_header: &str,
    mixin_key: &str,
) -> Result<u64, AttemptError> {
    let params = BTreeMap::from([("bvid".to_owned(), bvid.to_owned())]);
    let signed = sign_parameters(params, mixin_key, unix_timestamp());
    let response = client
        .get(format!("{VIEW_URL}?{signed}"))
        .header(ACCEPT_ENCODING, "identity")
        .header(USER_AGENT, BILIBILI_DESKTOP_UA)
        .header(REFERER, BILIBILI_REFERER)
        .header(COOKIE, cookie_header)
        .send()
        .await
        .map_err(|error| AttemptError::Fatal(format!("Bilibili view request failed: {error}")))?;
    if response.status().as_u16() == 412 {
        return Err(AttemptError::WafBlocked("Bilibili view returned HTTP 412".to_owned()));
    }
    if !response.status().is_success() {
        return Err(AttemptError::Fatal(format!(
            "Bilibili view returned HTTP {}",
            response.status()
        )));
    }
    let body = response
        .bytes()
        .await
        .map_err(|error| AttemptError::Fatal(format!("failed to read view body: {error}")))?;
    if let Some(reason) = wbi_refresh_reason(&body) {
        return Err(AttemptError::RefreshWbi(reason));
    }
    let envelope: ViewEnvelope = serde_json::from_slice(&body)
        .map_err(|error| AttemptError::Fatal(format!("invalid Bilibili view JSON: {error}")))?;
    if matches!(envelope.code, -412 | -352) {
        return Err(AttemptError::WafBlocked(format!(
            "Bilibili view WAF code {}",
            envelope.code
        )));
    }
    if envelope.code != 0 {
        return Err(AttemptError::Fatal(format!(
            "Bilibili view failed with code {}: {}",
            envelope.code, envelope.message
        )));
    }
    let data = envelope
        .data
        .ok_or_else(|| AttemptError::Fatal("Bilibili view response has no data".to_owned()))?;
    data.cid
        .or_else(|| data.pages.first().map(|p| p.cid))
        .ok_or_else(|| AttemptError::Fatal("Bilibili view response has no cid".to_owned()))
}

async fn fetch_playurl_once(
    client: &reqwest::Client,
    bvid: &str,
    cid: u64,
    cookie_header: &str,
    mixin_key: &str,
) -> Result<PlayurlEnvelope, AttemptError> {
    let mut params = BTreeMap::new();
    params.insert("bvid".to_owned(), bvid.to_owned());
    params.insert("cid".to_owned(), cid.to_string());
    params.insert("fnval".to_owned(), "4048".to_owned());
    params.insert("fnver".to_owned(), "0".to_owned());
    params.insert("qn".to_owned(), "0".to_owned());
    let signed = sign_parameters(params, mixin_key, unix_timestamp());

    let response = client
        .get(format!("{PLAYURL_URL}?{signed}"))
        .header(ACCEPT_ENCODING, "identity")
        .header(USER_AGENT, BILIBILI_DESKTOP_UA)
        .header(REFERER, format!("https://www.bilibili.com/video/{bvid}"))
        .header(COOKIE, cookie_header)
        .send()
        .await
        .map_err(|error| AttemptError::Fatal(format!("Bilibili playurl request failed: {error}")))?;
    if response.status().as_u16() == 412 {
        return Err(AttemptError::WafBlocked(
            "Bilibili playurl returned HTTP 412".to_owned(),
        ));
    }
    if !response.status().is_success() {
        return Err(AttemptError::Fatal(format!(
            "Bilibili playurl returned HTTP {}",
            response.status()
        )));
    }
    let body = response
        .bytes()
        .await
        .map_err(|error| AttemptError::Fatal(format!("failed to read playurl body: {error}")))?;
    if let Some(reason) = wbi_refresh_reason(&body) {
        return Err(AttemptError::RefreshWbi(reason));
    }
    let envelope: PlayurlEnvelope = serde_json::from_slice(&body)
        .map_err(|error| AttemptError::Fatal(format!("invalid Bilibili playurl JSON: {error}")))?;
    if matches!(envelope.code, -412 | -352) {
        return Err(AttemptError::WafBlocked(format!(
            "Bilibili playurl WAF code {}",
            envelope.code
        )));
    }
    if envelope.code != 0 {
        return Err(AttemptError::Fatal(format!(
            "Bilibili playurl failed with code {}: {}",
            envelope.code, envelope.message
        )));
    }
    Ok(envelope)
}

fn wbi_refresh_reason(body: &[u8]) -> Option<String> {
    let envelope: serde_json::Value = serde_json::from_slice(body).ok()?;
    let code = envelope.get("code")?.as_i64()?;
    let message = envelope.get("message").and_then(|v| v.as_str()).unwrap_or("");
    let has_v_voucher = envelope
        .get("data")
        .and_then(|data| data.get("v_voucher"))
        .and_then(serde_json::Value::as_str)
        .is_some();
    if !should_refresh_wbi(code, message, has_v_voucher) {
        return None;
    }
    Some(if code != 0 {
        format!("code {code}: {message}")
    } else {
        "response contained v_voucher".to_owned()
    })
}

fn select_audio(
    data: Option<&PlayurlData>,
    quality: BilibiliAudioQuality,
) -> Result<&AudioStream, String> {
    let audio = data
        .and_then(|d| d.dash.as_ref())
        .map(|dash| dash.audio.as_slice())
        .ok_or_else(|| "Bilibili playurl response has no data.dash.audio".to_owned())?;
    if audio.is_empty() {
        return Err("Bilibili playurl data.dash.audio is empty".to_owned());
    }
    for preferred_id in quality.candidates() {
        if let Some(stream) = audio.iter().find(|stream| stream.id == preferred_id) {
            return Ok(stream);
        }
    }
    Err("no browser-playable AAC audio stream found in data.dash.audio".to_owned())
}

fn select_muxed_durl(data: Option<&PlayurlData>) -> Result<&DurlStream, String> {
    let durl = data
        .and_then(|d| if d.durl.is_empty() { None } else { Some(&d.durl) })
        .ok_or_else(|| "Bilibili playurl response has no data.durl".to_owned())?;
    Ok(&durl[0])
}

fn is_volatile_mcdn_host(url: &str) -> bool {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(|h| h.to_ascii_lowercase()))
        .is_some_and(|host| {
            host.contains("mcdn.")
                || host.contains("szbdyd.com")
                || host.contains("mountaintoys.cn")
        })
}

fn ordered_candidates<'a>(urls: Vec<&'a str>) -> Vec<&'a str> {
    let mut ordered = urls;
    ordered.sort_by_key(|url| {
        let allowed = reqwest::Url::parse(url)
            .ok()
            .and_then(|parsed| parsed.host_str().map(is_allowed_cdn_host))
            .unwrap_or(false);
        if !allowed {
            2
        } else if is_volatile_mcdn_host(url) {
            1
        } else {
            0
        }
    });
    ordered
}

fn url_host(url: &str) -> String {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_else(|| "<invalid-host>".to_owned())
}

async fn first_working_audio_url<'a>(
    client: &reqwest::Client,
    audio: &'a AudioStream,
) -> Result<&'a str, String> {
    let candidates = ordered_candidates(audio.url_candidates());
    if candidates.is_empty() {
        return Err(format!("selected audio id {} has no candidate URLs", audio.id));
    }
    let mut failed_hosts = BTreeSet::new();
    let mut last_error = None;
    for candidate in candidates {
        let host = url_host(candidate);
        if failed_hosts.contains(&host) {
            continue;
        }
        match probe_audio_url(client, candidate).await {
            Ok(_) => return Ok(candidate),
            Err(error) => {
                failed_hosts.insert(host);
                last_error = Some(error);
            }
        }
    }
    Err(format!(
        "all audio URLs for id {} failed probe: {}",
        audio.id,
        last_error.unwrap_or_else(|| "unknown error".to_owned())
    ))
}

async fn first_working_muxed_url(
    client: &reqwest::Client,
    durl: &DurlStream,
) -> Result<String, String> {
    let candidates = ordered_candidates(durl.url_candidates());
    if candidates.is_empty() {
        return Err("durl entry has no candidate URLs".to_owned());
    }
    let mut failed_hosts = BTreeSet::new();
    let mut last_error = None;
    for candidate in candidates {
        let host = url_host(candidate);
        if failed_hosts.contains(&host) {
            continue;
        }
        match probe_audio_url(client, candidate).await {
            Ok(probe) if probe.looks_mp4() => return Ok(normalize_url(candidate)),
            Ok(_) => {
                last_error = Some("durl stream is not MP4 (unsupported container)".to_owned());
            }
            Err(error) => {
                failed_hosts.insert(host);
                last_error = Some(error);
            }
        }
    }
    Err(format!(
        "all durl URLs failed probe: {}",
        last_error.unwrap_or_else(|| "unknown error".to_owned())
    ))
}

struct ProbeResult {
    head: Vec<u8>,
}

impl ProbeResult {
    fn looks_mp4(&self) -> bool {
        looks_like_mp4_head(&self.head)
    }
}

fn looks_like_mp4_head(bytes: &[u8]) -> bool {
    bytes.len() >= 8 && &bytes[4..8] == b"ftyp"
}

async fn probe_audio_url(client: &reqwest::Client, url: &str) -> Result<ProbeResult, String> {
    let response = client
        .get(url)
        .header(ACCEPT_ENCODING, "identity")
        .header(USER_AGENT, BILIBILI_DESKTOP_UA)
        .header(REFERER, BILIBILI_REFERER)
        .header(RANGE, AUDIO_PROBE_RANGE)
        .send()
        .await
        .map_err(|error| format!("probe request failed: {error}"))?;
    let status = response.status().as_u16();
    if status != 200 && status != 206 {
        return Err(format!("probe returned HTTP {status}"));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("failed to read probe bytes: {error}"))?;
    if bytes.is_empty() {
        return Err("probe returned zero bytes".to_owned());
    }
    Ok(ProbeResult {
        head: bytes[..bytes.len().min(16)].to_vec(),
    })
}

#[derive(Deserialize)]
struct SpiEnvelope {
    code: i64,
    #[serde(default)]
    message: String,
    data: SpiData,
}

#[derive(Deserialize)]
struct SpiData {
    #[serde(default)]
    b_3: String,
    #[serde(default)]
    b_4: String,
}

#[derive(Deserialize)]
struct ViewEnvelope {
    code: i64,
    #[serde(default)]
    message: String,
    data: Option<ViewData>,
}

#[derive(Deserialize)]
struct ViewData {
    cid: Option<u64>,
    #[serde(default)]
    pages: Vec<ViewPage>,
}

#[derive(Deserialize)]
struct ViewPage {
    cid: u64,
}

#[derive(Deserialize)]
struct PlayurlEnvelope {
    code: i64,
    #[serde(default)]
    message: String,
    data: Option<PlayurlData>,
}

#[derive(Deserialize)]
struct PlayurlData {
    dash: Option<DashData>,
    #[serde(default)]
    durl: Vec<DurlStream>,
}

#[derive(Deserialize)]
struct DashData {
    #[serde(default)]
    audio: Vec<AudioStream>,
}

#[derive(Deserialize)]
struct AudioStream {
    id: i64,
    #[serde(rename = "baseUrl")]
    base_url_camel: Option<String>,
    #[serde(rename = "base_url")]
    base_url_snake: Option<String>,
    #[serde(rename = "backupUrl", default)]
    backup_url_camel: Vec<String>,
    #[serde(rename = "backup_url", default)]
    backup_url_snake: Vec<String>,
}

impl AudioStream {
    fn base_url(&self) -> Option<&str> {
        self.base_url_camel
            .as_deref()
            .filter(|v| !v.trim().is_empty())
            .or_else(|| self.base_url_snake.as_deref().filter(|v| !v.trim().is_empty()))
    }

    fn url_candidates(&self) -> Vec<&str> {
        let mut urls = Vec::new();
        if let Some(base) = self.base_url() {
            urls.push(base);
        }
        for url in self
            .backup_url_camel
            .iter()
            .chain(self.backup_url_snake.iter())
        {
            if !url.trim().is_empty() && !urls.contains(&url.as_str()) {
                urls.push(url.as_str());
            }
        }
        urls
    }
}

#[derive(Deserialize)]
struct DurlStream {
    url: String,
    #[serde(rename = "backup_url", default)]
    backup_url_snake: Vec<String>,
    #[serde(rename = "backupUrl", default)]
    backup_url_camel: Vec<String>,
}

impl DurlStream {
    fn url_candidates(&self) -> Vec<&str> {
        let mut urls = Vec::new();
        if !self.url.trim().is_empty() {
            urls.push(self.url.as_str());
        }
        for url in self
            .backup_url_camel
            .iter()
            .chain(self.backup_url_snake.iter())
        {
            if !url.trim().is_empty() && !urls.contains(&url.as_str()) {
                urls.push(url.as_str());
            }
        }
        urls
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_aac_tracks_by_quality_and_skips_non_aac() {
        let data = PlayurlData {
            dash: Some(DashData {
                audio: vec![
                    AudioStream {
                        id: 30251,
                        base_url_camel: Some("https://upos.bilivideo.com/flac.m4s".into()),
                        base_url_snake: None,
                        backup_url_camel: vec![],
                        backup_url_snake: vec![],
                    },
                    AudioStream {
                        id: 30280,
                        base_url_camel: Some("https://upos.bilivideo.com/192k.m4s".into()),
                        base_url_snake: None,
                        backup_url_camel: vec![],
                        backup_url_snake: vec![],
                    },
                    AudioStream {
                        id: 30232,
                        base_url_camel: Some("https://upos.bilivideo.com/132k.m4s".into()),
                        base_url_snake: None,
                        backup_url_camel: vec![],
                        backup_url_snake: vec![],
                    },
                    AudioStream {
                        id: 30216,
                        base_url_camel: Some("https://upos.bilivideo.com/64k.m4s".into()),
                        base_url_snake: None,
                        backup_url_camel: vec![],
                        backup_url_snake: vec![],
                    },
                ],
            }),
            durl: vec![],
        };

        assert_eq!(select_audio(Some(&data), BilibiliAudioQuality::Highest).unwrap().id, 30280);
        assert_eq!(select_audio(Some(&data), BilibiliAudioQuality::High).unwrap().id, 30232);
        assert_eq!(select_audio(Some(&data), BilibiliAudioQuality::Standard).unwrap().id, 30216);
    }

    #[test]
    fn orders_stable_mirrors_ahead_of_mcdn() {
        let urls = ordered_candidates(vec![
            "https://xy123.mcdn.bilivideo.cn/a.m4s",
            "https://unknown.example.com/b.m4s",
            "https://upos-sz-mirrorcos.bilivideo.com/c.m4s",
        ]);
        assert_eq!(
            urls,
            vec![
                "https://upos-sz-mirrorcos.bilivideo.com/c.m4s",
                "https://xy123.mcdn.bilivideo.cn/a.m4s",
                "https://unknown.example.com/b.m4s",
            ]
        );
    }

    #[test]
    fn validates_mp4_ftyp_signature() {
        assert!(looks_like_mp4_head(b"\x00\x00\x00\x18ftypisom"));
        assert!(!looks_like_mp4_head(b"FLV\x01\x05\x00\x00\x00"));
    }
}
