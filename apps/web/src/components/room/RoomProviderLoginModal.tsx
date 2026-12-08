"use client";

import { useEffect, useState } from "react";
import type { AuthSession, RoomLoginProvider } from "@soqaro/shared";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { NeteaseSourcePanel, QqMusicSourcePanel } from "./ProviderSourcePanel";
import { roomLoginProviderLabel } from "@/features/room/hooks/use-room-provider-auth-guard";

type RoomProviderLoginModalProps = {
  open: boolean;
  activeSession: AuthSession | null;
  providers: RoomLoginProvider[];
  focusedProvider: RoomLoginProvider | null;
  onDismiss: () => void;
  onProviderConnected: (provider: RoomLoginProvider) => void;
};

export function RoomProviderLoginModal({
  open,
  activeSession,
  providers,
  focusedProvider,
  onDismiss,
  onProviderConnected
}: RoomProviderLoginModalProps) {
  const [selectedProvider, setSelectedProvider] = useState<RoomLoginProvider>(
    focusedProvider ?? providers[0] ?? "netease"
  );

  useEffect(() => {
    if (focusedProvider && providers.includes(focusedProvider)) {
      setSelectedProvider(focusedProvider);
    } else if (providers.length > 0 && !providers.includes(selectedProvider)) {
      setSelectedProvider(providers[0]);
    }
  }, [focusedProvider, providers, selectedProvider]);

  if (providers.length === 0 || !activeSession) {
    return null;
  }

  const providerListText = providers.map(roomLoginProviderLabel).join("、");

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onDismiss(); }}>
      <DialogContent className="max-w-md" data-testid="room-provider-login-modal">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-foreground">
            登录音乐平台账号
          </DialogTitle>
          <DialogDescription className="text-xs text-foreground-muted">
            当前房间包含 {providerListText} 曲目，登录后即可同步收听。
          </DialogDescription>
        </DialogHeader>

        {providers.length > 1 ? (
          <div className="flex items-center gap-1.5 rounded-lg border-[0.5px] border-surface-border bg-surface/40 p-1">
            {providers.map((provider) => {
              const active = selectedProvider === provider;
              return (
                <button
                  key={provider}
                  type="button"
                  onClick={() => setSelectedProvider(provider)}
                  className={
                    active
                      ? "flex-1 rounded-md bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition-colors duration-200 ease-out"
                      : "flex-1 rounded-md px-3 py-1.5 text-xs font-medium text-foreground-muted hover:text-foreground transition-colors duration-200 ease-out"
                  }
                >
                  {roomLoginProviderLabel(provider)}
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="min-w-0">
          {selectedProvider === "netease" ? (
            <NeteaseSourcePanel
              activeSession={activeSession}
              mode="account"
              onAccountChange={(connected) => {
                if (connected) onProviderConnected("netease");
              }}
            />
          ) : (
            <QqMusicSourcePanel
              activeSession={activeSession}
              mode="account"
              onAccountChange={(connected) => {
                if (connected) onProviderConnected("qqmusic");
              }}
            />
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
            稍后再说
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
