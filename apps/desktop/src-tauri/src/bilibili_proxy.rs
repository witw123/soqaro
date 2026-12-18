use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::header::{
    ACCEPT_ENCODING, ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_ORIGIN, ACCESS_CONTROL_EXPOSE_HEADERS,
    CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, ETAG, IF_RANGE, LAST_MODIFIED,
    RANGE, REFERER, USER_AGENT,
};
use axum::http::{HeaderMap, Method, Request, Response, StatusCode};
use axum::routing::get;
use axum::Router;
use reqwest::redirect::Policy;
use std::collections::HashMap;
use std::io;
use std::net::{Ipv4Addr, TcpListener};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;
use uuid::Uuid;

use crate::bilibili_wbi::{BILIBILI_DESKTOP_UA, BILIBILI_REFERER};

pub const STREAM_SESSION_TTL: Duration = Duration::from_secs(60 * 60);
const MAX_REGISTERED_STREAMS: usize = 64;

// Browser-blocked port union (WHATWG Fetch / Chromium / WebKit), matching Jmiao11/bili-music.
const BROWSER_BLOCKED_PORTS: &[u16] = &[
    0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101,
    102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427,
    465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990,
    993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667,
    6668, 6669, 6679, 6697, 10080,
];
const SAFE_PORT_BIND_ATTEMPTS: usize = 32;

const ALLOWED_CDN_SUFFIXES: &[&str] = &[
    "bilivideo.com",
    "bilivideo.cn",
    "hdslb.com",
    "acgvideo.com",
    "biliapi.net",
    "szbdyd.com",
    "mountaintoys.cn",
];
const ALLOWED_EXACT_MIRRORS: &[&str] = &["upos-hz-mirrorakam.akamaized.net"];

#[derive(Clone)]
pub struct StreamEntry {
    pub url: reqwest::Url,
    pub expires_at: Instant,
}

#[derive(Clone)]
pub struct BilibiliProxyState {
    pub client: reqwest::Client,
    pub streams: Arc<RwLock<HashMap<String, StreamEntry>>>,
}

impl BilibiliProxyState {
    pub fn new() -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .redirect(Policy::none())
            .build()
            .map_err(|error| format!("failed to build Bilibili proxy HTTP client: {error}"))?;
        Ok(Self {
            client,
            streams: Arc::new(RwLock::new(HashMap::new())),
        })
    }

    pub async fn register_remote_url(&self, raw_url: &str) -> Result<String, String> {
        let parsed =
            reqwest::Url::parse(raw_url).map_err(|_| "invalid Bilibili audio URL".to_owned())?;
        validate_cdn_url(&parsed)?;

        let now = Instant::now();
        let token = Uuid::new_v4().simple().to_string();
        let mut guard = self.streams.write().await;
        guard.retain(|_, entry| entry.expires_at > now);
        if guard.len() >= MAX_REGISTERED_STREAMS {
            if let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, entry)| entry.expires_at)
                .map(|(key, _)| key.clone())
            {
                guard.remove(&oldest_key);
            }
        }
        guard.insert(
            token.clone(),
            StreamEntry {
                url: parsed,
                expires_at: now + STREAM_SESSION_TTL,
            },
        );
        Ok(token)
    }
}

pub fn is_allowed_cdn_host(host: &str) -> bool {
    let normalized = host.trim().to_ascii_lowercase();
    ALLOWED_EXACT_MIRRORS.contains(&normalized.as_str())
        || ALLOWED_CDN_SUFFIXES
            .iter()
            .any(|suffix| normalized == *suffix || normalized.ends_with(&format!(".{suffix}")))
}

pub fn validate_cdn_url(url: &reqwest::Url) -> Result<(), String> {
    if url.scheme() != "https" && url.scheme() != "http" {
        return Err("Bilibili audio URL uses a disallowed scheme".to_owned());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "Bilibili audio URL has no host".to_owned())?;
    if !is_allowed_cdn_host(host) {
        return Err(format!("Bilibili audio CDN host is not allowed: {host}"));
    }
    Ok(())
}

pub fn bind_browser_safe_loopback() -> io::Result<TcpListener> {
    bind_browser_safe_loopback_with(|| {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        Ok((listener, port))
    })
}

fn bind_browser_safe_loopback_with<T>(
    mut bind: impl FnMut() -> io::Result<(T, u16)>,
) -> io::Result<T> {
    let mut rejected = Vec::new();
    for _ in 0..SAFE_PORT_BIND_ATTEMPTS {
        let (listener, port) = bind()?;
        if !BROWSER_BLOCKED_PORTS.contains(&port) {
            return Ok(listener);
        }
        // Keep rejected port occupied during attempts so the OS allocates a different port.
        rejected.push(listener);
    }
    Err(io::Error::new(
        io::ErrorKind::AddrNotAvailable,
        format!("no browser-safe loopback port after {SAFE_PORT_BIND_ATTEMPTS} attempts"),
    ))
}

pub fn start_loopback_proxy(state: BilibiliProxyState) -> Result<u16, String> {
    let std_listener = bind_browser_safe_loopback()
        .map_err(|error| format!("failed to bind loopback Bilibili proxy: {error}"))?;
    std_listener
        .set_nonblocking(true)
        .map_err(|error| format!("failed to set loopback listener nonblocking: {error}"))?;
    let port = std_listener
        .local_addr()
        .map_err(|error| format!("failed to read loopback proxy address: {error}"))?
        .port();

    let app = Router::new()
        .route("/bilibili/stream/{token}", get(proxy_audio).head(proxy_audio))
        .with_state(state);

    tauri::async_runtime::spawn(async move {
        let listener = match tokio::net::TcpListener::from_std(std_listener) {
            Ok(listener) => listener,
            Err(error) => {
                eprintln!("[bilibili-proxy] failed to adopt tokio TcpListener: {error}");
                return;
            }
        };
        if let Err(error) = axum::serve(listener, app).await {
            eprintln!("[bilibili-proxy] loopback server stopped: {error}");
        }
    });

    Ok(port)
}

async fn proxy_audio(
    State(state): State<BilibiliProxyState>,
    Path(token): Path<String>,
    request: Request<Body>,
) -> Response<Body> {
    let method = request.method().clone();
    if method != Method::GET && method != Method::HEAD {
        return empty_response(StatusCode::METHOD_NOT_ALLOWED);
    }

    let entry = {
        let streams = state.streams.read().await;
        streams.get(&token).cloned()
    };
    let Some(entry) = entry else {
        return empty_response(StatusCode::NOT_FOUND);
    };
    if entry.expires_at <= Instant::now() {
        state.streams.write().await.remove(&token);
        return empty_response(StatusCode::GONE);
    }

    let mut upstream_request = state
        .client
        .request(method.clone(), entry.url)
        .header(REFERER, BILIBILI_REFERER)
        .header(USER_AGENT, BILIBILI_DESKTOP_UA)
        .header(ACCEPT_ENCODING, "identity");
    upstream_request = forward_request_header(request.headers(), upstream_request, RANGE);
    upstream_request = forward_request_header(request.headers(), upstream_request, IF_RANGE);

    let upstream = match upstream_request.send().await {
        Ok(response) => response,
        Err(error) => {
            eprintln!("[bilibili-proxy] upstream request failed: {error}");
            return empty_response(StatusCode::BAD_GATEWAY);
        }
    };

    let status = upstream.status();
    let mut response = Response::builder()
        .status(status)
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(ACCEPT_RANGES, "bytes")
        .header(
            ACCESS_CONTROL_EXPOSE_HEADERS,
            "Accept-Ranges, Content-Length, Content-Range, Content-Type, ETag, Last-Modified",
        );

    for name in [
        CONTENT_LENGTH,
        CONTENT_RANGE,
        ETAG,
        LAST_MODIFIED,
        CACHE_CONTROL,
    ] {
        if let Some(value) = upstream.headers().get(&name) {
            response = response.header(name, value);
        }
    }

    // Normalize missing or application/octet-stream content-type to audio/mp4 for macOS WKWebView.
    let upstream_content_type = upstream
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .unwrap_or("");
    let normalized_content_type = if upstream_content_type.is_empty()
        || upstream_content_type.eq_ignore_ascii_case("application/octet-stream")
    {
        "audio/mp4"
    } else {
        upstream_content_type
    };
    response = response.header(CONTENT_TYPE, normalized_content_type);

    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        Body::from_stream(upstream.bytes_stream())
    };
    response
        .body(body)
        .unwrap_or_else(|_| empty_response(StatusCode::INTERNAL_SERVER_ERROR))
}

fn forward_request_header(
    headers: &HeaderMap,
    request: reqwest::RequestBuilder,
    name: axum::http::HeaderName,
) -> reqwest::RequestBuilder {
    if let Some(value) = headers.get(&name) {
        request.header(name, value.clone())
    } else {
        request
    }
}

fn empty_response(status: StatusCode) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Body::empty())
        .expect("static loopback proxy response must be valid")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_blocked_ports_are_rejected_when_binding() {
        let mut attempts = 0;
        let selected = bind_browser_safe_loopback_with(|| {
            let port = [6000, 10080, 18421][attempts];
            attempts += 1;
            Ok((port, port))
        })
        .unwrap();
        assert_eq!(attempts, 3);
        assert_eq!(selected, 18421);
    }

    #[test]
    fn cdn_url_validation_restricts_to_bilibili_hosts() {
        assert!(validate_cdn_url(
            &reqwest::Url::parse("https://upos-sz-mirrorcos.bilivideo.com/track.m4s").unwrap()
        )
        .is_ok());
        assert!(validate_cdn_url(
            &reqwest::Url::parse("https://upos-hz-mirrorakam.akamaized.net/track.m4s").unwrap()
        )
        .is_ok());
        assert!(validate_cdn_url(
            &reqwest::Url::parse("https://evil-bilivideo.com/track.m4s").unwrap()
        )
        .is_err());
        assert!(validate_cdn_url(
            &reqwest::Url::parse("http://127.0.0.1:8080/secret").unwrap()
        )
        .is_err());
    }
}
