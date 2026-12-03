"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { Download, Upload } from "lucide-react";
import {
  adminDatabaseBackupSchema,
  type AdminDatabaseBackup,
  type AdminDatabaseImportResult,
  type AdminMaintenanceResult,
  type AdminOverview,
  type AdminProviderHealth
} from "@soqaro/shared";
import { adminApi } from "@/lib/network/admin-api";
import { HealthRow, HealthText, Icon, PanelHeader, formatUptime, translateRedisMode } from "../ui";

function summarizeBackup(backup: AdminDatabaseBackup) {
  const t = backup.tables;
  const favorites =
    t.userFavoriteAlbums.length + t.userFavoriteTracks.length + t.userFavoriteArtists.length;
  const taste =
    t.userTasteEvents.length + t.userTasteEntities.length + t.userRecommendationExclusions.length;
  const sessionsAndAccounts =
    t.userSessions.length + t.adminSessions.length + t.neteaseAccounts.length + t.qqMusicAccounts.length;
  const ops =
    t.operationalIncidents.length +
    t.adminAuditLogs.length +
    t.roomTombstones.length +
    t.roomTrackDeletions.length +
    t.roomReactions.length +
    t.userRoomActivities.length;
  const total = Object.values(t).reduce((sum, rows) => sum + rows.length, 0);

  return {
    total,
    items: [
      { label: "用户", count: t.users.length },
      { label: "房间", count: t.roomStates.length },
      { label: "歌单", count: t.playlists.length },
      { label: "聊天记录", count: t.roomChatMessages.length },
      { label: "收藏数据", count: favorites },
      { label: "听歌画像", count: taste },
      { label: "系统公告", count: t.systemAnnouncements.length },
      { label: "会话与音源绑定", count: sessionsAndAccounts },
      { label: "运维与审计", count: ops }
    ]
  };
}

export function System({
  overview,
  onRefresh
}: {
  overview: AdminOverview | null;
  onRefresh?: () => Promise<void>;
}) {
  const [providers, setProviders] = useState<AdminProviderHealth[]>([]);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");

  // 自愈与运维
  const [maintaining, setMaintaining] = useState(false);
  const [maintenanceResult, setMaintenanceResult] = useState<AdminMaintenanceResult | null>(null);
  const [maintenanceError, setMaintenanceError] = useState("");

  // 数据库备份与恢复
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState("");
  const [backupError, setBackupError] = useState("");
  const [pendingFileName, setPendingFileName] = useState("");
  const [pendingBackup, setPendingBackup] = useState<AdminDatabaseBackup | null>(null);
  const [confirmPhrase, setConfirmPhrase] = useState("");
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<AdminDatabaseImportResult | null>(null);

  const checkProviders = useCallback(async () => {
    setChecking(true);
    setError("");
    try {
      const res = await adminApi.providerHealth();
      setProviders(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "检测音源连通性失败");
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkProviders();
  }, [checkProviders]);

  async function handleMaintenance() {
    setMaintaining(true);
    setMaintenanceError("");
    try {
      const result = await adminApi.runMaintenance();
      setMaintenanceResult(result);
    } catch (err) {
      setMaintenanceError(err instanceof Error ? err.message : "执行系统自愈维护失败");
    } finally {
      setMaintaining(false);
    }
  }

  async function handleExportDatabase() {
    setExporting(true);
    setBackupError("");
    setExportNotice("");
    try {
      const { backup, filename } = await adminApi.exportDatabase();
      const summary = summarizeBackup(backup);
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setExportNotice(`已导出 ${filename}，包含全部 21 张表共 ${summary.total} 条记录`);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : "导出数据库备份失败");
    } finally {
      setExporting(false);
    }
  }

  async function handleSelectBackupFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBackupError("");
    setImportResult(null);
    setConfirmPhrase("");
    try {
      const text = await file.text();
      const parsedJson: unknown = JSON.parse(text);
      const parsed = adminDatabaseBackupSchema.safeParse(parsedJson);
      if (!parsed.success) {
        setPendingBackup(null);
        setPendingFileName("");
        setBackupError("备份文件格式无效，请选择由 Soqaro 导出的全库 JSON 备份文件。");
        return;
      }
      setPendingBackup(parsed.data);
      setPendingFileName(file.name);
    } catch {
      setPendingBackup(null);
      setPendingFileName("");
      setBackupError("无法解析该 JSON 文件，请检查文件是否完整。");
    }
  }

  function handleClearPendingBackup() {
    setPendingBackup(null);
    setPendingFileName("");
    setConfirmPhrase("");
    setBackupError("");
  }

  async function handleImportDatabase() {
    if (!pendingBackup || confirmPhrase.trim() !== "RESTORE") return;
    setImporting(true);
    setBackupError("");
    setImportResult(null);
    try {
      const result = await adminApi.importDatabase({
        backup: pendingBackup,
        confirmPhrase: "RESTORE"
      });
      setImportResult(result);
      setPendingBackup(null);
      setPendingFileName("");
      setConfirmPhrase("");
      if (result.sessionPreserved) {
        await onRefresh?.();
      }
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : "恢复数据库失败");
    } finally {
      setImporting(false);
    }
  }

  const pendingSummary = pendingBackup ? summarizeBackup(pendingBackup) : null;

  const prismaUp = overview?.dependencies.prisma === "up";
  const redisUp = overview?.dependencies.redis === "up";

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xs font-semibold text-foreground">服务运行时与依赖诊断</h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            className="inline-flex items-center gap-1.5 rounded-md border-[0.5px] border-[var(--slate-6)] bg-surface px-2.5 py-1 text-xs hover:bg-[var(--slate-4)] transition-colors disabled:opacity-50"
            onClick={() => void handleMaintenance()}
            disabled={maintaining}
          >
            <Icon name="refresh" size={12} className={maintaining ? "animate-spin" : ""} />
            <span>{maintaining ? "正在执行清理..." : "一键自愈与清理"}</span>
          </button>
          <button
            className="inline-flex items-center gap-1.5 rounded-md border-[0.5px] border-[var(--slate-6)] bg-surface px-2.5 py-1 text-xs hover:bg-[var(--slate-4)] transition-colors disabled:opacity-50"
            onClick={() => void checkProviders()}
            disabled={checking}
          >
            <Icon name="refresh" size={12} className={checking ? "animate-spin" : ""} />
            <span>{checking ? "探测中..." : "探测外部音源"}</span>
          </button>
        </div>
      </div>

      {/* 自愈维护结果提示 */}
      {maintenanceResult ? (
        <div className="rounded-lg border-[0.5px] border-radix-green-6 bg-radix-green-3 p-3 text-xs text-radix-green-11 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span>
              已完成自愈清理：清理过期会话 {maintenanceResult.cleanedSessions} 条，清理失效房间墓碑 {maintenanceResult.cleanedTombstones} 条
            </span>
            {maintenanceResult.redisLatencyMs !== null ? (
              <span className="font-mono">Redis 探测延时 {maintenanceResult.redisLatencyMs}ms</span>
            ) : null}
          </div>
          <button
            className="hover:underline text-xs"
            onClick={() => setMaintenanceResult(null)}
          >
            关闭
          </button>
        </div>
      ) : null}

      {maintenanceError ? (
        <div className="rounded-lg border-[0.5px] border-radix-red-6 bg-radix-red-3 p-3 text-xs text-radix-red-11">
          {maintenanceError}
        </div>
      ) : null}

      {/* 运行时服务与网络网关遥测 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-surface">
          <PanelHeader title="基础设施依赖" />
          <div className="p-3.5 space-y-1">
            <HealthRow
              label="PostgreSQL 数据库"
              value={prismaUp ? "正常" : "异常"}
              status={prismaUp ? "healthy" : "critical"}
            />
            <HealthRow
              label="Redis 存储服务"
              value={
                redisUp
                  ? `正常 (${translateRedisMode(overview?.dependencies.redisMode ?? "")})`
                  : "异常"
              }
              status={redisUp ? "healthy" : "critical"}
            />
            <HealthRow
              label="在线服务实例"
              value={`${overview?.instances ?? 0} 个`}
              status="info"
            />
            {overview?.runtime ? (
              <>
                <HealthRow
                  label="进程运行时长"
                  value={formatUptime(overview.runtime.uptimeSeconds)}
                />
                <HealthRow
                  label="V8 堆内存"
                  value={`${overview.runtime.memoryHeapUsedMb} MB / ${overview.runtime.memoryHeapTotalMb} MB`}
                />
                <HealthRow
                  label="物理常驻内存 (RSS)"
                  value={`${overview.runtime.memoryRssMb} MB`}
                />
              </>
            ) : null}
          </div>
        </div>

        <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-surface">
          <PanelHeader title="网络网关与同步遥测" />
          <div className="p-3.5 space-y-1">
            <HealthRow
              label="WebSocket 实时连接"
              value={`${overview?.network.wsConnections ?? 0} 个活跃会话`}
              status="info"
            />
            <HealthRow
              label="实时房间数"
              value={`${overview?.rooms.active ?? 0} / ${overview?.rooms.total ?? 0}`}
            />
            <HealthRow
              label="播放控制冲突计数"
              value={`${overview?.network.playbackConflicts ?? 0} 次`}
              status={(overview?.network.playbackConflicts ?? 0) > 0 ? "degraded" : "healthy"}
            />
            <HealthRow
              label="WebRTC ICE 穿透失败"
              value={`${overview?.network.iceFailures ?? 0} 次`}
              status={(overview?.network.iceFailures ?? 0) > 0 ? "critical" : "healthy"}
            />
            <HealthRow
              label="实时广播/同步异常"
              value={`${overview?.network.realtimeFailures ?? 0} 次`}
              status={(overview?.network.realtimeFailures ?? 0) > 0 ? "critical" : "healthy"}
            />
          </div>
        </div>
      </div>

      {/* 外部音源健康看板 */}
      <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-surface">
        <PanelHeader title="外部音频源连通性" />
        {error ? (
          <div className="p-3 text-xs text-radix-red-11 bg-radix-red-3 border-b-[0.5px] border-[var(--slate-6)]">
            {error}
          </div>
        ) : null}
        <div className="divide-y divide-[var(--slate-6)]/60">
          {providers.length ? (
            providers.map((item) => (
              <div key={item.provider} className="p-3.5 flex items-center justify-between gap-4 text-xs">
                <div className="flex items-center gap-3">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      item.status === "healthy"
                        ? "bg-radix-green-9"
                        : item.status === "degraded"
                        ? "bg-radix-amber-9"
                        : "bg-radix-red-9"
                    }`}
                  />
                  <div>
                    <div className="font-medium text-foreground">{item.name}</div>
                    <div className="text-xs text-foreground-muted mt-0.5">{item.message ?? "就绪"}</div>
                  </div>
                </div>

                <div className="flex items-center gap-4 text-right shrink-0">
                  <div>
                    <div className="text-xs text-foreground-muted">凭据</div>
                    <div className="font-mono text-xs">
                      {item.hasCredentials ? (
                        <span className="text-radix-green-11">已配置 Cookie</span>
                      ) : (
                        <span className="text-foreground-muted">访客模式</span>
                      )}
                    </div>
                  </div>

                  <div className="min-w-[70px]">
                    <div className="text-xs text-foreground-muted">响应时延</div>
                    <div className="font-mono text-xs text-foreground">
                      {item.latencyMs !== null ? `${item.latencyMs} ms` : "-"}
                    </div>
                  </div>

                  <div className="min-w-[60px]">
                    <div className="text-xs text-foreground-muted">状态</div>
                    <HealthText value={item.status} />
                  </div>
                </div>
              </div>
            ))
          ) : (
            <div className="p-6 text-center text-xs text-foreground-muted">
              {checking ? "正在探测音源连通性..." : "暂无探测数据"}
            </div>
          )}
        </div>
      </div>

      {/* 数据库备份与恢复 */}
      <div className="rounded-lg border-[0.5px] border-[var(--slate-6)] bg-surface">
        <PanelHeader title="数据库备份与恢复" hint="全部 21 张数据表" />
        <div className="p-3.5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-foreground-muted">
              覆盖用户、房间、歌单、聊天、收藏、听歌画像、音源绑定、公告与审计日志，用于完整备份和灾备恢复。
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-md border-[0.5px] border-[var(--slate-6)] bg-background-secondary px-2.5 py-1.5 text-xs text-foreground hover:bg-[var(--slate-4)] transition-colors duration-[250ms] ease-out disabled:opacity-50 cursor-pointer"
                onClick={() => void handleExportDatabase()}
                disabled={exporting || importing}
              >
                <Download size={13} />
                <span>{exporting ? "正在导出..." : "导出全库备份"}</span>
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-md border-[0.5px] border-[var(--slate-6)] bg-background-secondary px-2.5 py-1.5 text-xs text-foreground hover:bg-[var(--slate-4)] transition-colors duration-[250ms] ease-out disabled:opacity-50 cursor-pointer"
                onClick={() => fileInputRef.current?.click()}
                disabled={exporting || importing}
              >
                <Upload size={13} />
                <span>选择备份文件恢复</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                aria-label="选择数据库备份文件"
                onChange={(event) => void handleSelectBackupFile(event)}
              />
            </div>
          </div>

          {exportNotice ? (
            <div className="rounded-md border-[0.5px] border-radix-green-6 bg-radix-green-3 px-3 py-2 text-xs text-radix-green-11 flex items-center justify-between gap-3">
              <span>{exportNotice}</span>
              <button type="button" className="hover:underline shrink-0" onClick={() => setExportNotice("")}>
                关闭
              </button>
            </div>
          ) : null}

          {importResult ? (
            <div className="rounded-md border-[0.5px] border-radix-green-6 bg-radix-green-3 px-3 py-2 text-xs text-radix-green-11 flex items-center justify-between gap-3">
              <span>
                数据库恢复完成，共写入 {importResult.totalRows} 条记录
                {importResult.sessionPreserved ? "，已自动刷新面板数据。" : "，当前管理员会话已变更，请重新登录。"}
              </span>
              <button type="button" className="hover:underline shrink-0" onClick={() => setImportResult(null)}>
                关闭
              </button>
            </div>
          ) : null}

          {backupError ? (
            <div className="rounded-md border-[0.5px] border-radix-red-6 bg-radix-red-3 px-3 py-2 text-xs text-radix-red-11">
              {backupError}
            </div>
          ) : null}

          {pendingBackup && pendingSummary ? (
            <div className="rounded-md border-[0.5px] border-radix-amber-6 bg-radix-amber-3/50 p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-medium text-foreground">
                  待恢复文件：{pendingFileName}（共 {pendingSummary.total} 条记录）
                </div>
                <div className="text-xs text-foreground-muted font-mono">
                  导出时间 {new Date(pendingBackup.exportedAt).toLocaleString()}
                </div>
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                {pendingSummary.items.map((item) => (
                  <div
                    key={item.label}
                    className="rounded border-[0.5px] border-[var(--slate-6)] bg-background-secondary px-2.5 py-1.5 flex items-center justify-between gap-2"
                  >
                    <span className="text-foreground-muted truncate">{item.label}</span>
                    <span className="font-mono font-medium text-foreground">{item.count}</span>
                  </div>
                ))}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1 border-t-[0.5px] border-radix-amber-6/60">
                <div className="text-radix-amber-11">
                  恢复将清空并覆盖当前全部数据库表，请输入 RESTORE 确认执行。
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    type="text"
                    value={confirmPhrase}
                    onChange={(event) => setConfirmPhrase(event.target.value)}
                    placeholder="输入 RESTORE"
                    aria-label="输入 RESTORE 确认恢复"
                    disabled={importing}
                    className="h-8 w-32 rounded-md border-[0.5px] border-[var(--slate-6)] bg-background-secondary px-2.5 text-xs font-mono text-foreground placeholder:text-foreground-muted focus:outline-none focus:border-radix-red-8"
                  />
                  <button
                    type="button"
                    className="h-8 rounded-md border-[0.5px] border-radix-red-7 bg-radix-red-9 px-3 text-xs font-medium text-white hover:bg-radix-red-10 transition-colors duration-[250ms] ease-out disabled:opacity-40 cursor-pointer"
                    disabled={importing || confirmPhrase.trim() !== "RESTORE"}
                    onClick={() => void handleImportDatabase()}
                  >
                    {importing ? "正在恢复..." : "确认覆盖恢复"}
                  </button>
                  <button
                    type="button"
                    className="h-8 rounded-md border-[0.5px] border-[var(--slate-6)] bg-background-secondary px-2.5 text-xs text-foreground-muted hover:text-foreground transition-colors duration-[250ms] ease-out disabled:opacity-40 cursor-pointer"
                    disabled={importing}
                    onClick={handleClearPendingBackup}
                  >
                    取消
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
