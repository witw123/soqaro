# 本地根目录存储设计

状态：`已实现（v2）`

最后更新：`2026-12-21`

## 1. 目标与边界

Soqaro 每个运行环境仅使用一个本地磁盘根目录，不把音频缓存存进浏览器存储（IndexedDB / Cache Storage / OPFS）：

- **桌面端（Tauri）**：固定为可执行文件所在目录；
- **安卓端（Capacitor）**：固定为系统应用数据目录 `filesDir`；
- **网页端（Chrome / Edge）**：登录后经 `StorageRootGate` 强制授权本地磁盘目录（`FileSystemDirectoryHandle` 句柄指针保存在浏览器 `soqaro-local-root-v1` IndexedDB，音频文件全部落在磁盘；不支持目录授权的浏览器直接阻断，不降级 OPFS）。

不保留任何旧版仓库目录结构（如 `repository.json`、`catalog/`、`library/`、`assets/`、`jobs/`、`cache/artwork/`、`cache/previews/`）的兼容或迁移逻辑。

## 2. 目录结构

```text
<root>/
├── .soqaro/
│   └── cache/
│       └── audio/
│           └── <provider>_<trackId>_<quality>.<ext>
└── <用户原有音乐文件与子目录>/   # 仅网页端在「本地目录」只读扫描播放，永不修改或删除
```

- `.soqaro/cache/audio/` 是 Soqaro 唯一写入与清理的目录；
- 缓存文件命名规则：`<provider>_<sanitizedTrackId>_<quality>.<ext>`（超过 96 字符的 `trackId` 截断并附带 8 位稳定哈希防冲突，单文件上限 120 MB）；
- 网页端根目录中 `.soqaro/` 之外的音频文件（`mp3`/`flac`/`m4a`/`wav`/`ogg`/`aac`/`opus`/`webm`）仅用于本地扫描与个人播放，不移动、不修改、不删除。

## 3. 缓存读写与零服务器流量原则

- **本地磁盘优先**：个人播放与房间同步播放均优先查找 `.soqaro/cache/audio/` 命中直接播放；若本地缓存文件解码异常，房间播放自动回退一次上游直连并覆盖修复坏缓存。
- **零服务器流量写盘**：缓存写入严禁经过任何 Soqaro 服务端代理路由（`/v1/...` 或 `useCredentials: true`）：
  - 桌面端（Tauri）通过原生 `cache_audio_to_local_storage` 在 Rust 侧流式直连写盘（覆盖第三方 HTTPS 音源与本机 `127.0.0.1` B 站回环代理，零 WebView IPC/Base64 拷贝），并延后至 `<audio>` 缓冲稳定后执行；
  - 网页端仅对允许 CORS 的直连源以 `cache: "no-store"` 直接拉取写盘，不落浏览器缓存。
- **原子提交**：桌面端与安卓端先写入 `<target>.writing-<uuid>` 再重命名提交；网页端通过 File System Access API `createWritable()` 原子提交。
