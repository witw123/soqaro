"use client";

import { useEffect, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { LocalPlayerProvider } from "@/features/playback/local-player-context";
import { awayRoomChangeEvent, readAwayRoomId } from "@/lib/domain/away-room";
import { DesktopLyricsProvider } from "@/features/playback/desktop-lyrics-context";
import { ShellBackButton } from "./ShellBackButton";
import { applyUiScale, applyUiTheme, appSettingsChangeEvent, getAppSettings } from "@/features/settings/settings-store";

import { isCapacitorRuntime } from "@/lib/desktop/tauri";
import { requestNotificationPermission } from "@/features/playback/system-notifications";
import { useAppUpdate } from "@/features/update/use-app-update";
import {
  installStaleChunkRecovery,
  runAppVersionCacheCleanupIfNeeded
} from "@/features/update/update-cache-cleanup";
import { UpdatePromptDialog } from "@/components/update/UpdatePromptDialog";
import { AppPersistentPlayer } from "@/components/bottom-player/AppPersistentPlayer";
import { resolvePlaybackOwnership } from "@/features/playback/playback-ownership";
import { useSessionIdentity } from "@/features/session/use-session-identity";
import { WorkspaceQueryProvider } from "@/features/workspace/workspace-query-provider";
import { AppRouteShell } from "./AppRouteShell";
import { StorageRootGate } from "./StorageRootGate";
import { SoftGlassBackdrop } from "@/components/ui/soft-glass";

const SoqaroApp = dynamic(
  () => import("@/components/soqaro-app").then((mod) => mod.SoqaroApp),
  { ssr: false }
);

const DesktopLyricsOverlay = dynamic(
  () => import("@/components/desktop-lyrics").then((mod) => mod.DesktopLyricsOverlay),
  { ssr: false }
);

export function PersistentRoomRuntime({ children }: { children: ReactNode }) {
  return (
    <StorageRootGate>
      <RoomRuntime>{children}</RoomRuntime>
    </StorageRootGate>
  );
}

function RoomRuntime({ children }: { children: ReactNode }) {
  const [hasMounted, setHasMounted] = useState(false);
  const pathname = usePathname();
  const isLyricsWindow =
    pathname === "/desktop-lyrics" ||
    (typeof window !== "undefined" && window.location.search.includes("window=desktop-lyrics"));
  const [awayRoomId, setAwayRoomId] = useState<string | null>(null);
  const { activeSession } = useSessionIdentity({
    sessionStorageKey: "soqaro-session",
    initialStatusMessage: ""
  });

  useEffect(() => {
    const disposeChunkRecovery = installStaleChunkRecovery();
    void runAppVersionCacheCleanupIfNeeded();
    setHasMounted(true);
    // 水合完成后空闲时预热运行时分块，既不影响初次水合又保证进房迅速
    const prewarm = () => {
      void import("@/components/soqaro-app");
    };
    if (typeof window !== "undefined") {
      if ("requestIdleCallback" in window && typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(prewarm, { timeout: 2000 });
      } else {
        setTimeout(prewarm, 500);
      }
    }
    return () => {
      disposeChunkRecovery();
    };
  }, []);

  useEffect(() => {
    if (isCapacitorRuntime()) {
      void requestNotificationPermission();
    }
  }, []);

  useEffect(() => {
    if (isLyricsWindow) return;
    const syncAwayRoom = () => setAwayRoomId(readAwayRoomId());
    syncAwayRoom();
    window.addEventListener(awayRoomChangeEvent, syncAwayRoom);
    window.addEventListener("storage", syncAwayRoom);
    return () => {
      window.removeEventListener(awayRoomChangeEvent, syncAwayRoom);
      window.removeEventListener("storage", syncAwayRoom);
    };
  }, [isLyricsWindow]);

  useEffect(() => {
    if (isLyricsWindow) return;
    const syncAppearance = () => {
      const settings = getAppSettings();
      applyUiTheme(settings.uiTheme);
      applyUiScale(settings.layout.uiScale);
    };
    syncAppearance();
    window.addEventListener(appSettingsChangeEvent, syncAppearance);
    window.addEventListener("storage", syncAppearance);
    return () => {
      window.removeEventListener(appSettingsChangeEvent, syncAppearance);
      window.removeEventListener("storage", syncAppearance);
    };
  }, [isLyricsWindow]);

  const { owner, routeRoomId, runtimeRoomId } = resolvePlaybackOwnership(
    pathname, awayRoomId, isLyricsWindow
  );
  const isWorkspaceRoute = Boolean(
    pathname && (pathname === "/rooms" || pathname === "/app" || pathname.startsWith("/app/"))
  );
  const shouldMountAppShell = !isLyricsWindow && (isWorkspaceRoute || Boolean(routeRoomId));
  const { result: updateResult, isPromptOpen: isUpdatePromptOpen, dismissPrompt: dismissUpdatePrompt } = useAppUpdate({
    autoCheck: !isLyricsWindow
  });

  return (
    <DesktopLyricsProvider activeSource={owner}>
      {!isLyricsWindow ? <SoftGlassBackdrop /> : null}
      <WorkspaceQueryProvider key={activeSession?.userId ?? "anonymous"}>
        <LocalPlayerProvider active={owner === "local"}>
          {shouldMountAppShell ? (
            <AppRouteShell active={isWorkspaceRoute} pathname={pathname}>
              {isWorkspaceRoute ? children : null}
            </AppRouteShell>
          ) : (
            children
          )}
          {owner === "local" ? <AppPersistentPlayer /> : null}
          {hasMounted && runtimeRoomId ? (
            <SoqaroApp
              key={runtimeRoomId}
              backgroundOnly={!routeRoomId}
              initialRoomId={runtimeRoomId}
              workspaceOnly
            />
          ) : null}
        </LocalPlayerProvider>
      </WorkspaceQueryProvider>
      <DesktopLyricsOverlay />
      <ShellBackButton />
      <UpdatePromptDialog
        onDismiss={dismissUpdatePrompt}
        open={isUpdatePromptOpen}
        result={updateResult}
      />
    </DesktopLyricsProvider>
  );
}
