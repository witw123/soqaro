"use client";

import { useMemo, useState, type CSSProperties } from "react";
import { ChevronRight, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ClientRuntimeStorageStats } from "@/features/library/client-storage-stats";
import type {
  CachedAudioFileEntry,
  LocalAudioFileEntry
} from "@/features/library/local-root-storage";
import {
  formatStorageBytes,
  formatStoragePercent,
  formatStorageTimestamp,
  getStorageProviderLabel,
  getStorageQualityLabel
} from "./storage-formatters";

const INITIAL_VISIBLE_ROWS = 50;

export type ProportionSegment = {
  id: string;
  label: string;
  bytes: number;
  countLabel: string;
  colorVar: string;
};

export function StorageProportionBar({
  segments,
  totalBytes
}: {
  segments: ProportionSegment[];
  totalBytes: number;
}) {
  const nonZeroSegments = segments.filter((segment) => segment.bytes > 0);
  const summaryText =
    totalBytes > 0
      ? segments
          .filter((segment) => segment.bytes > 0)
          .map(
            (segment) =>
              `${segment.label} ${formatStorageBytes(segment.bytes)} (${formatStoragePercent(segment.bytes, totalBytes)})`
          )
          .join("，")
      : "暂无占用数据";

  return (
    <div className="space-y-2.5">
      <div
        aria-label={`存储空间构成：${summaryText}`}
        className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--slate-4)]"
        role="img"
      >
        {nonZeroSegments.length > 0 && totalBytes > 0 ? (
          nonZeroSegments.map((segment, index) => {
            const pct = (segment.bytes / totalBytes) * 100;
            return (
              <div
                className={index > 0 ? "border-l border-[var(--slate-2)]" : undefined}
                key={segment.id}
                style={{
                  width: `${pct}%`,
                  minWidth: "4px",
                  backgroundColor: segment.colorVar
                }}
              />
            );
          })
        ) : (
          <div className="h-full w-full bg-[var(--slate-4)]" />
        )}
      </div>

      <ul className="grid grid-cols-1 gap-x-5 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-4">
        {segments.map((segment) => (
          <li className="flex items-center justify-between gap-2 text-xs" key={segment.id}>
            <span className="flex min-w-0 items-center gap-2 text-[var(--slate-11)]">
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-[2px]"
                style={{ backgroundColor: segment.colorVar }}
              />
              <span className="truncate">{segment.label}</span>
            </span>
            <span className="flex shrink-0 items-baseline gap-1.5 tabular-nums">
              <span className="font-medium text-[var(--slate-12)]">
                {formatStorageBytes(segment.bytes)}
              </span>
              <span className="text-[var(--slate-10)]">
                {totalBytes > 0 ? formatStoragePercent(segment.bytes, totalBytes) : segment.countLabel}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export type BreakdownRowItem = {
  id: string;
  label: string;
  bytes: number;
  countText: string;
  barColor?: string;
  actionLabel?: string;
  actionAriaLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
};

export function StorageBreakdownList({
  title,
  items,
  totalBytes
}: {
  title: string;
  items: BreakdownRowItem[];
  totalBytes: number;
}) {
  if (items.length === 0) return null;

  return (
    <div className="space-y-2.5">
      <h4 className="text-xs font-medium text-[var(--slate-11)]">{title}</h4>
      <ul className="space-y-2">
        {items.map((item) => {
          const widthPct = totalBytes > 0 ? Math.max(2, (item.bytes / totalBytes) * 100) : 0;
          return (
            <li className="space-y-1" key={item.id}>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 truncate font-medium text-[var(--slate-12)]">
                  {item.label}
                </span>
                <div className="flex shrink-0 items-center gap-2.5 tabular-nums">
                  <span className="text-[var(--slate-11)]">{item.countText}</span>
                  <span className="min-w-[4.25rem] text-right font-medium text-[var(--slate-12)]">
                    {formatStorageBytes(item.bytes)}
                  </span>
                  {item.onAction && item.actionLabel ? (
                    <button
                      aria-label={item.actionAriaLabel ?? item.actionLabel}
                      className="rounded px-1.5 py-0.5 text-xs text-[var(--slate-11)] transition-colors duration-[250ms] ease-out hover:bg-[var(--red-3)] hover:text-[var(--red-11)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
                      disabled={item.actionDisabled}
                      onClick={item.onAction}
                      type="button"
                    >
                      {item.actionLabel}
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--slate-4)]">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.min(100, widthPct)}%`,
                    backgroundColor: item.barColor ?? "var(--blue-9)"
                  }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function CacheFilesDisclosure({
  files,
  canDelete,
  deletingFileName,
  onDeleteFile
}: {
  files: CachedAudioFileEntry[];
  canDelete: boolean;
  deletingFileName: string | null;
  onDeleteFile: (file: CachedAudioFileEntry) => void;
}) {
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<"size" | "recent">("size");
  const [showAll, setShowAll] = useState(false);

  const providers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const file of files) {
      counts.set(file.provider, (counts.get(file.provider) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([provider, count]) => ({ provider, count }))
      .sort((a, b) => b.count - a.count);
  }, [files]);

  const effectiveFilter =
    providerFilter === "all" || providers.some((item) => item.provider === providerFilter)
      ? providerFilter
      : "all";

  const visibleFiles = useMemo(() => {
    const filtered =
      effectiveFilter === "all"
        ? files
        : files.filter((file) => file.provider === effectiveFilter);
    const sorted = [...filtered].sort((a, b) =>
      sortBy === "recent"
        ? b.lastModified - a.lastModified || b.bytes - a.bytes
        : b.bytes - a.bytes || b.lastModified - a.lastModified
    );
    return sorted;
  }, [effectiveFilter, files, sortBy]);

  if (files.length === 0) return null;

  const slicedFiles = showAll ? visibleFiles : visibleFiles.slice(0, INITIAL_VISIBLE_ROWS);

  return (
    <details className="storage-disclosure rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)]">
      <summary className="storage-disclosure__summary flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-[var(--slate-12)] transition-colors duration-[250ms] ease-out hover:bg-[var(--slate-3)]">
        <span className="flex items-center gap-1.5">
          <ChevronRight
            aria-hidden="true"
            className="storage-disclosure__chevron h-3.5 w-3.5 shrink-0 text-[var(--slate-11)]"
          />
          <span>缓存文件明细</span>
        </span>
        <span className="tabular-nums text-[var(--slate-11)]">{files.length} 个文件</span>
      </summary>

      <div className="space-y-3 border-t-[0.5px] border-[var(--slate-6)] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {providers.length > 1 ? (
            <div aria-label="按来源筛选" className="flex flex-wrap items-center gap-1.5" role="group">
              <button
                aria-pressed={effectiveFilter === "all"}
                className={`rounded-md border-[0.5px] px-2 py-1 text-xs transition-colors duration-[250ms] ease-out cursor-pointer ${
                  effectiveFilter === "all"
                    ? "border-[var(--blue-7)] bg-[var(--blue-3)] font-medium text-[var(--blue-11)]"
                    : "border-[var(--slate-6)] bg-[var(--slate-3)] text-[var(--slate-11)] hover:text-[var(--slate-12)]"
                }`}
                onClick={() => {
                  setProviderFilter("all");
                  setShowAll(false);
                }}
                type="button"
              >
                全部 ({files.length})
              </button>
              {providers.map((item) => (
                <button
                  aria-pressed={effectiveFilter === item.provider}
                  className={`rounded-md border-[0.5px] px-2 py-1 text-xs transition-colors duration-[250ms] ease-out cursor-pointer ${
                    effectiveFilter === item.provider
                      ? "border-[var(--blue-7)] bg-[var(--blue-3)] font-medium text-[var(--blue-11)]"
                      : "border-[var(--slate-6)] bg-[var(--slate-3)] text-[var(--slate-11)] hover:text-[var(--slate-12)]"
                  }`}
                  key={item.provider}
                  onClick={() => {
                    setProviderFilter(item.provider);
                    setShowAll(false);
                  }}
                  type="button"
                >
                  {getStorageProviderLabel(item.provider)} ({item.count})
                </button>
              ))}
            </div>
          ) : (
            <span className="text-xs text-[var(--slate-11)]">
              共 {visibleFiles.length} 个缓存文件
            </span>
          )}

          <div aria-label="排序方式" className="flex items-center gap-1" role="group">
            <button
              aria-pressed={sortBy === "size"}
              className={`rounded-md border-[0.5px] px-2 py-1 text-xs transition-colors duration-[250ms] ease-out cursor-pointer ${
                sortBy === "size"
                  ? "border-[var(--slate-7)] bg-[var(--slate-4)] font-medium text-[var(--slate-12)]"
                  : "border-transparent text-[var(--slate-11)] hover:text-[var(--slate-12)]"
              }`}
              onClick={() => setSortBy("size")}
              type="button"
            >
              按大小
            </button>
            <button
              aria-pressed={sortBy === "recent"}
              className={`rounded-md border-[0.5px] px-2 py-1 text-xs transition-colors duration-[250ms] ease-out cursor-pointer ${
                sortBy === "recent"
                  ? "border-[var(--slate-7)] bg-[var(--slate-4)] font-medium text-[var(--slate-12)]"
                  : "border-transparent text-[var(--slate-11)] hover:text-[var(--slate-12)]"
              }`}
              onClick={() => setSortBy("recent")}
              type="button"
            >
              按时间
            </button>
          </div>
        </div>

        <div
          aria-label="缓存文件列表"
          className="storage-table-wrapper rounded-md border-[0.5px] border-[var(--slate-6)]"
          role="region"
          tabIndex={0}
        >
          <table
            className="storage-table storage-table--cache w-full text-left text-xs"
            style={
              {
                "--col-2": '"来源"',
                "--col-3": '"音质"',
                "--col-4": '"格式"',
                "--col-5": '"大小"',
                "--col-6": '"写入时间"'
              } as CSSProperties
            }
          >
            <thead>
              <tr>
                <th scope="col">曲目标识 / 文件名</th>
                <th scope="col">来源</th>
                <th scope="col">音质</th>
                <th scope="col">格式</th>
                <th className="text-right" scope="col">
                  大小
                </th>
                <th className="text-right" scope="col">
                  写入时间
                </th>
                {canDelete ? (
                  <th className="text-right" scope="col">
                    操作
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {slicedFiles.map((file) => (
                <tr key={file.relativePath}>
                  <th className="font-normal" scope="row">
                    <div className="storage-table__primary-cell min-w-0 max-w-[14rem] sm:max-w-[18rem]">
                      <code className="block truncate font-mono text-xs text-[var(--slate-12)]">
                        {file.provider === "other" ? file.fileName : file.trackId}
                      </code>
                      {file.provider !== "other" ? (
                        <span className="block truncate text-xs text-[var(--slate-10)]">
                          {file.fileName}
                        </span>
                      ) : null}
                    </div>
                  </th>
                  <td className="whitespace-nowrap text-[var(--slate-11)]">
                    {getStorageProviderLabel(file.provider)}
                  </td>
                  <td className="whitespace-nowrap text-[var(--slate-11)]">
                    {getStorageQualityLabel(file.quality)}
                  </td>
                  <td className="whitespace-nowrap font-mono text-[var(--slate-11)]">
                    {file.extension}
                  </td>
                  <td className="whitespace-nowrap text-right font-medium tabular-nums text-[var(--slate-12)]">
                    {formatStorageBytes(file.bytes)}
                  </td>
                  <td className="whitespace-nowrap text-right tabular-nums text-[var(--slate-11)]">
                    {formatStorageTimestamp(file.lastModified)}
                  </td>
                  {canDelete ? (
                    <td className="storage-table__action-cell whitespace-nowrap text-right">
                      <button
                        aria-label={`删除缓存文件 ${file.fileName}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--slate-11)] transition-colors duration-[250ms] ease-out hover:bg-[var(--red-3)] hover:text-[var(--red-11)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
                        disabled={deletingFileName !== null}
                        onClick={() => onDeleteFile(file)}
                        type="button"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!showAll && visibleFiles.length > INITIAL_VISIBLE_ROWS ? (
          <div className="flex justify-center">
            <Button
              onClick={() => setShowAll(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              显示全部 {visibleFiles.length} 个文件
            </Button>
          </div>
        ) : null}
      </div>
    </details>
  );
}

export function LocalAudioFilesDisclosure({
  files
}: {
  files: LocalAudioFileEntry[];
}) {
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<"size" | "name" | "recent">("size");
  const [showAll, setShowAll] = useState(false);

  const visibleFiles = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    const filtered = trimmed
      ? files.filter(
          (file) =>
            file.title.toLowerCase().includes(trimmed) ||
            file.artist.toLowerCase().includes(trimmed) ||
            file.relativePath.toLowerCase().includes(trimmed)
        )
      : files;
    return [...filtered].sort((a, b) => {
      if (sortBy === "name") {
        return a.title.localeCompare(b.title, "zh-Hans-CN");
      }
      if (sortBy === "recent") {
        return b.lastModified - a.lastModified || b.bytes - a.bytes;
      }
      return b.bytes - a.bytes || a.title.localeCompare(b.title, "zh-Hans-CN");
    });
  }, [files, query, sortBy]);

  if (files.length === 0) return null;

  const slicedFiles = showAll ? visibleFiles : visibleFiles.slice(0, INITIAL_VISIBLE_ROWS);

  return (
    <details className="storage-disclosure rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)]">
      <summary className="storage-disclosure__summary flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-[var(--slate-12)] transition-colors duration-[250ms] ease-out hover:bg-[var(--slate-3)]">
        <span className="flex items-center gap-1.5">
          <ChevronRight
            aria-hidden="true"
            className="storage-disclosure__chevron h-3.5 w-3.5 shrink-0 text-[var(--slate-11)]"
          />
          <span>根目录音频明细</span>
        </span>
        <span className="tabular-nums text-[var(--slate-11)]">{files.length} 首歌曲</span>
      </summary>

      <div className="space-y-3 border-t-[0.5px] border-[var(--slate-6)] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {files.length > 8 ? (
            <div className="relative min-w-[11rem] flex-1 max-w-xs">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--slate-10)]"
              />
              <input
                aria-label="筛选本地音频文件"
                className="h-8 w-full rounded-md border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-1)] pl-8 pr-2.5 text-xs text-[var(--slate-12)] placeholder:text-[var(--slate-10)] focus:border-accent focus:outline-none"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setShowAll(false);
                }}
                placeholder="筛选歌名、歌手或路径…"
                type="search"
                value={query}
              />
            </div>
          ) : (
            <span className="text-xs text-[var(--slate-11)]">
              共 {visibleFiles.length} 首音频
            </span>
          )}

          <div aria-label="排序方式" className="flex items-center gap-1" role="group">
            {(
              [
                { id: "size", label: "按大小" },
                { id: "name", label: "按名称" },
                { id: "recent", label: "按时间" }
              ] as const
            ).map((option) => (
              <button
                aria-pressed={sortBy === option.id}
                className={`rounded-md border-[0.5px] px-2 py-1 text-xs transition-colors duration-[250ms] ease-out cursor-pointer ${
                  sortBy === option.id
                    ? "border-[var(--slate-7)] bg-[var(--slate-4)] font-medium text-[var(--slate-12)]"
                    : "border-transparent text-[var(--slate-11)] hover:text-[var(--slate-12)]"
                }`}
                key={option.id}
                onClick={() => setSortBy(option.id)}
                type="button"
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div
          aria-label="根目录音频列表"
          className="storage-table-wrapper rounded-md border-[0.5px] border-[var(--slate-6)]"
          role="region"
          tabIndex={0}
        >
          <table
            className="storage-table w-full text-left text-xs"
            style={
              {
                "--col-2": '"目录"',
                "--col-3": '"格式"',
                "--col-4": '"大小"',
                "--col-5": '"修改时间"'
              } as CSSProperties
            }
          >
            <thead>
              <tr>
                <th scope="col">曲目</th>
                <th scope="col">所在目录</th>
                <th scope="col">格式</th>
                <th className="text-right" scope="col">
                  大小
                </th>
                <th className="text-right" scope="col">
                  修改时间
                </th>
              </tr>
            </thead>
            <tbody>
              {slicedFiles.map((file) => (
                <tr key={file.relativePath}>
                  <th className="font-normal" scope="row">
                    <div className="storage-table__primary-cell min-w-0 max-w-[14rem] sm:max-w-[18rem]">
                      <span className="block truncate font-medium text-[var(--slate-12)]">
                        {file.title}
                      </span>
                      <span className="block truncate text-xs text-[var(--slate-11)]">
                        {file.artist}
                      </span>
                    </div>
                  </th>
                  <td className="max-w-[14rem] truncate text-[var(--slate-11)]">
                    {file.directory ? <code>{file.directory}</code> : "根目录"}
                  </td>
                  <td className="whitespace-nowrap font-mono text-[var(--slate-11)]">
                    {file.extension}
                  </td>
                  <td className="whitespace-nowrap text-right font-medium tabular-nums text-[var(--slate-12)]">
                    {formatStorageBytes(file.bytes)}
                  </td>
                  <td className="whitespace-nowrap text-right tabular-nums text-[var(--slate-11)]">
                    {formatStorageTimestamp(file.lastModified)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!showAll && visibleFiles.length > INITIAL_VISIBLE_ROWS ? (
          <div className="flex justify-center">
            <Button
              onClick={() => setShowAll(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              显示全部 {visibleFiles.length} 首歌曲
            </Button>
          </div>
        ) : null}
      </div>
    </details>
  );
}

export function RuntimeStorageSection({
  runtimeStats,
  loaded,
  pending,
  cleaningRuntime,
  onRequestCleanRuntime
}: {
  runtimeStats: ClientRuntimeStorageStats | null;
  loaded: boolean;
  pending: boolean;
  cleaningRuntime: boolean;
  onRequestCleanRuntime: () => void;
}) {
  const quota = runtimeStats?.originQuota;
  const quotaUsagePercent =
    quota && quota.supported && quota.quotaBytes > 0
      ? Math.min(100, (quota.usageBytes / quota.quotaBytes) * 100)
      : 0;

  return (
    <section
      className="rounded-xl border-[0.5px] border-[var(--slate-6)] bg-surface/40 p-4 sm:p-5 space-y-4"
      data-testid="client-storage-card"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-[var(--slate-12)]">应用运行数据</h3>
          <span className="text-xs text-[var(--slate-11)]">配置与运行缓存</span>
        </div>
        <Button
          disabled={pending || !loaded}
          onClick={onRequestCleanRuntime}
          size="sm"
          type="button"
          variant="outline"
        >
          {cleaningRuntime ? "清理中…" : "清理运行缓存"}
        </Button>
      </div>

      <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3">
          <dt className="text-xs text-[var(--slate-11)]">配置存储</dt>
          <dd className="mt-1.5 text-sm font-medium tabular-nums text-[var(--slate-12)]">
            {loaded && runtimeStats ? formatStorageBytes(runtimeStats.localStorage.bytes) : "读取中…"}
          </dd>
          <dd className="mt-0.5 text-xs tabular-nums text-[var(--slate-10)]">
            {loaded && runtimeStats ? `${runtimeStats.localStorage.keyCount} 项键值` : "localStorage"}
          </dd>
        </div>

        <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3">
          <dt className="text-xs text-[var(--slate-11)]">会话临时数据</dt>
          <dd className="mt-1.5 text-sm font-medium tabular-nums text-[var(--slate-12)]">
            {loaded && runtimeStats ? formatStorageBytes(runtimeStats.sessionStorage.bytes) : "读取中…"}
          </dd>
          <dd className="mt-0.5 text-xs tabular-nums text-[var(--slate-10)]">
            {loaded && runtimeStats
              ? `${runtimeStats.sessionStorage.keyCount} 项键值`
              : "sessionStorage"}
          </dd>
        </div>

        <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3">
          <dt className="text-xs text-[var(--slate-11)]">网页缓存</dt>
          <dd className="mt-1.5 text-sm font-medium tabular-nums text-[var(--slate-12)]">
            {loaded && runtimeStats
              ? runtimeStats.cacheStorage.supported
                ? runtimeStats.cacheStorage.knownBytes > 0
                  ? formatStorageBytes(runtimeStats.cacheStorage.knownBytes)
                  : `${runtimeStats.cacheStorage.entryCount} 项`
                : "不可用"
              : "读取中…"}
          </dd>
          <dd className="mt-0.5 text-xs tabular-nums text-[var(--slate-10)]">
            {loaded && runtimeStats && runtimeStats.cacheStorage.supported
              ? `${runtimeStats.cacheStorage.bucketCount} 个缓存桶`
              : "Cache Storage"}
          </dd>
        </div>

        <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3">
          <dt className="text-xs text-[var(--slate-11)]">本地数据库</dt>
          <dd className="mt-1.5 text-sm font-medium tabular-nums text-[var(--slate-12)]">
            {loaded && runtimeStats
              ? runtimeStats.indexedDb.supported
                ? `${runtimeStats.indexedDb.databaseCount} 个库`
                : "仅基本模式"
              : "读取中…"}
          </dd>
          <dd className="mt-0.5 text-xs text-[var(--slate-10)]">IndexedDB</dd>
        </div>
      </dl>

      {loaded && quota && quota.supported && quota.quotaBytes > 0 ? (
        <div className="space-y-1.5 rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[var(--slate-11)]">浏览器 / WebView 源配额占用</span>
            <span className="tabular-nums text-[var(--slate-12)]">
              <span className="font-medium">{formatStorageBytes(quota.usageBytes)}</span>
              <span className="text-[var(--slate-10)]">
                {" "}
                / {formatStorageBytes(quota.quotaBytes)} ({formatStoragePercent(quota.usageBytes, quota.quotaBytes)})
              </span>
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--slate-4)]">
            <div
              className="h-full rounded-full bg-[var(--slate-9)]"
              style={{ width: `${quota.usageBytes > 0 ? Math.max(1.5, quotaUsagePercent) : 0}%` }}
            />
          </div>
          {quota.usageDetails.length > 0 ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1 pt-0.5 text-xs text-[var(--slate-11)] tabular-nums">
              {quota.usageDetails.map((detail) => (
                <span key={detail.key}>
                  {detail.label} {formatStorageBytes(detail.bytes)}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {loaded && runtimeStats ? (
        <details className="storage-disclosure rounded-lg border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-2)]">
          <summary className="storage-disclosure__summary flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-[var(--slate-12)] transition-colors duration-[250ms] ease-out hover:bg-[var(--slate-3)]">
            <span className="flex items-center gap-1.5">
              <ChevronRight
                aria-hidden="true"
                className="storage-disclosure__chevron h-3.5 w-3.5 shrink-0 text-[var(--slate-11)]"
              />
              <span>配置与运行数据明细</span>
            </span>
            <span className="tabular-nums text-[var(--slate-11)]">
              {formatStorageBytes(runtimeStats.totalBytes)}
            </span>
          </summary>

          <div className="space-y-4 border-t-[0.5px] border-[var(--slate-6)] p-3.5">
            {runtimeStats.localStorage.categories.length > 0 ? (
              <StorageBreakdownList
                items={runtimeStats.localStorage.categories.map((cat) => ({
                  id: cat.id,
                  label: cat.label,
                  bytes: cat.bytes,
                  countText: `${cat.keyCount} 项`,
                  barColor: "var(--slate-9)"
                }))}
                title="localStorage 分类占用"
                totalBytes={runtimeStats.localStorage.bytes}
              />
            ) : (
              <p className="text-xs text-[var(--slate-11)]">暂无 localStorage 记录。</p>
            )}

            {runtimeStats.indexedDb.databases.length > 0 ? (
              <div className="space-y-1.5">
                <h4 className="text-xs font-medium text-[var(--slate-11)]">IndexedDB 数据库</h4>
                <ul className="divide-y divide-[var(--slate-5)] rounded-md border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-1)]">
                  {runtimeStats.indexedDb.databases.map((db) => (
                    <li
                      className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                      key={db.name}
                    >
                      <span className="min-w-0 truncate">
                        <code className="font-mono text-[var(--slate-12)]">{db.name}</code>
                        <span className="ml-2 text-[var(--slate-11)]">{db.label}</span>
                      </span>
                      <span className="shrink-0 tabular-nums text-[var(--slate-10)]">
                        {db.version !== null ? `v${db.version}` : "—"}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {runtimeStats.cacheStorage.buckets.length > 0 ? (
              <div className="space-y-1.5">
                <h4 className="text-xs font-medium text-[var(--slate-11)]">Cache Storage 缓存桶</h4>
                <ul className="divide-y divide-[var(--slate-5)] rounded-md border-[0.5px] border-[var(--slate-6)] bg-[var(--slate-1)]">
                  {runtimeStats.cacheStorage.buckets.map((bucket) => (
                    <li
                      className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                      key={bucket.name}
                    >
                      <code className="min-w-0 truncate font-mono text-[var(--slate-12)]">
                        {bucket.name}
                      </code>
                      <span className="shrink-0 tabular-nums text-[var(--slate-11)]">
                        {bucket.entryCount} 项
                        {bucket.knownBytes > 0 ? ` (${formatStorageBytes(bucket.knownBytes)})` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </details>
      ) : null}
    </section>
  );
}
