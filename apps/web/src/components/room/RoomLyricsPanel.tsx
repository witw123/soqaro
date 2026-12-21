"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import {
  alignRoomLyricLines,
  getActiveRoomLyricIndex,
  getRoomLyricDisplayWords,
  getRoomLyricWordProgress,
  hasChineseLyrics,
  parseRoomLyrics
} from "@/features/playback/lyrics";

type RoomLyricsPanelProps = {
  lyrics: string | null;
  translatedLyrics?: string | null;
  romanizedLyrics?: string | null;
  status: "idle" | "loading" | "ready" | "error";
  positionMs: number;
  isPlaying: boolean;
  frozen?: boolean;
  className?: string;
  visibleLines?: number;
  fontScale?: "small" | "medium" | "large";
  align?: "center" | "left";
  immersive?: boolean;
  mobile?: boolean;
  showControls: boolean;
  showTranslation: boolean;
  showRomanized: boolean;
  offsetMs?: number;
  onOffsetChange?: (offsetMs: number) => void;
  onToggleTranslation?: () => void;
  onToggleRomanized?: () => void;
  onSeek?: (positionMs: number) => void;
};

export function RoomLyricsPanel({
  lyrics,
  translatedLyrics = null,
  romanizedLyrics = null,
  status,
  positionMs,
  isPlaying,
  frozen = false,
  className,
  visibleLines = 3,
  fontScale = "medium",
  align = "center",
  immersive = false,
  mobile = false,
  showControls,
  showTranslation,
  showRomanized,
  offsetMs = 0,
  onOffsetChange,
  onToggleTranslation,
  onToggleRomanized,
  onSeek
}: RoomLyricsPanelProps) {
  const isChineseLyrics = hasChineseLyrics(lyrics);
  const activeLyrics = lyrics?.trim() || translatedLyrics?.trim() || null;
  const lines = useMemo(() => parseRoomLyrics(activeLyrics), [activeLyrics]);
  const translatedLines = useMemo(
    () => (isChineseLyrics ? [] : parseRoomLyrics(translatedLyrics)),
    [isChineseLyrics, translatedLyrics]
  );
  const romanizedLines = useMemo(
    () => (isChineseLyrics ? [] : parseRoomLyrics(romanizedLyrics)),
    [isChineseLyrics, romanizedLyrics]
  );
  const translatedLinesByPrimary = useMemo(
    () => alignRoomLyricLines(lines, translatedLines),
    [lines, translatedLines]
  );
  const romanizedLinesByPrimary = useMemo(
    () => alignRoomLyricLines(lines, romanizedLines),
    [lines, romanizedLines]
  );
  const displayWordsByLine = useMemo(
    () => lines.map((_line, index) => getRoomLyricDisplayWords(lines, index)),
    [lines]
  );

  // High precision position interpolation with requestAnimationFrame
  const [smoothPositionMs, setSmoothPositionMs] = useState(positionMs);
  const anchorRef = useRef({ baseMs: positionMs, receivedAt: typeof performance !== "undefined" ? performance.now() : Date.now() });

  useEffect(() => {
    anchorRef.current = {
      baseMs: positionMs,
      receivedAt: typeof performance !== "undefined" ? performance.now() : Date.now()
    };
    setSmoothPositionMs(positionMs);
  }, [positionMs]);

  useEffect(() => {
    if (!isPlaying || frozen) {
      setSmoothPositionMs(positionMs);
      return;
    }

    let animationFrameId: number;
    let lastUpdateAt = 0;
    const tick = () => {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      if (now - lastUpdateAt >= 32) {
        lastUpdateAt = now;
        const elapsed = Math.max(0, now - anchorRef.current.receivedAt);
        setSmoothPositionMs(anchorRef.current.baseMs + elapsed);
      }
      animationFrameId = window.requestAnimationFrame(tick);
    };

    animationFrameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(animationFrameId);
  }, [isPlaying, frozen, positionMs]);

  const effectivePositionMs = Math.max(0, smoothPositionMs + offsetMs);
  const activeIndex = getActiveRoomLyricIndex(lines, effectivePositionMs);
  const activeLineRef = useRef<HTMLParagraphElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const startSentinelRef = useRef<HTMLDivElement | null>(null);
  const endSentinelRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextLineActivationRef = useRef(false);
  const [isSelectingPosition, setIsSelectingPosition] = useState(false);
  const [pendingSeekLineId, setPendingSeekLineId] = useState<string | null>(null);
  const isThreeLineView = visibleLines === 3;
  const isFiveLineView = visibleLines === 5;
  const isSevenLineView = visibleLines === 7;
  const alignmentClass = align === "left" ? "text-left" : "text-center";
  const lineAlignmentClass = align === "left" ? "ml-0 mr-auto justify-start text-left" : "mx-auto justify-center text-center";
  const canToggleTranslation = translatedLines.length > 0 && Boolean(onToggleTranslation);
  const canToggleRomanized = romanizedLines.length > 0 && Boolean(onToggleRomanized);
  const hasVisibleControls =
    showControls && ((!isChineseLyrics && (canToggleTranslation || canToggleRomanized)) || Boolean(onOffsetChange));
  const sectionPaddingClass =
    align === "left"
      ? "pl-2 pr-0 sm:pl-4 sm:pr-0"
      : mobile
        ? "px-0"
        : "px-3 sm:px-6";
  const lyricScrollPaddingClass =
    align === "left"
      ? "pl-5 pr-4 sm:pl-6 sm:pr-6"
      : mobile
        ? "px-1"
        : "px-3 sm:px-5";
  const panelHeightClass = immersive || mobile
    ? "h-full min-h-0 max-h-none"
    : isSevenLineView
      ? "h-[clamp(17rem,40vh,23rem)] max-h-[23rem] min-h-[17rem] sm:h-[clamp(20rem,46vh,26rem)] sm:max-h-[26rem] sm:min-h-[20rem]"
      : isFiveLineView
        ? "h-[clamp(12rem,29vh,20.5rem)] max-h-[20.5rem] min-h-[12rem] sm:h-[clamp(14rem,34vh,20.5rem)] sm:min-h-[18rem]"
        : isThreeLineView
          ? "h-[clamp(8rem,18vh,10rem)] max-h-[10rem] min-h-[8rem]"
          : "h-[clamp(8rem,18vh,10rem)] max-h-[10rem] min-h-[8rem]";

  useEffect(() => {
    const activeLine = activeLineRef.current;
    const scrollContainer = scrollContainerRef.current;
    if (!activeLine || !scrollContainer || activeIndex < 0 || isSelectingPosition) return;
    const containerRect = scrollContainer.getBoundingClientRect();
    const activeLineRect = activeLine.getBoundingClientRect();
    const targetTop = scrollContainer.scrollTop +
      activeLineRect.top -
      containerRect.top -
      (scrollContainer.clientHeight - activeLineRect.height) / 2;
    scrollContainer.scrollTo({
      top: Math.max(0, targetTop),
      behavior: isPlaying && !frozen ? "smooth" : "auto"
    });
  }, [activeIndex, frozen, isPlaying, isSelectingPosition, lines.length, visibleLines]);

  useEffect(() => {
    setIsSelectingPosition(false);
    setPendingSeekLineId(null);
  }, [lyrics]);

  // Clear pending seek highlight as soon as playback advances/activates any line.
  useEffect(() => {
    setPendingSeekLineId(null);
  }, [activeIndex]);

  // IntersectionObserver fallback for vertical scroll fade masks when
  // CSS scroll-driven animations (`animation-timeline: scroll()`) are unsupported.
  useEffect(() => {
    const scroller = scrollContainerRef.current;
    const startSentinel = startSentinelRef.current;
    const endSentinel = endSentinelRef.current;
    if (!scroller || !startSentinel || !endSentinel) return;
    if (typeof CSS !== "undefined" && CSS.supports?.("animation-timeline", "scroll()")) return;
    if (typeof IntersectionObserver === "undefined") {
      scroller.classList.add("lyrics-more-start", "lyrics-more-end");
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === startSentinel) {
            scroller.classList.toggle("lyrics-more-start", !entry.isIntersecting);
          } else if (entry.target === endSentinel) {
            scroller.classList.toggle("lyrics-more-end", !entry.isIntersecting);
          }
        }
      },
      { root: scroller, threshold: 0 }
    );
    observer.observe(startSentinel);
    observer.observe(endSentinel);
    return () => observer.disconnect();
  }, [lines.length]);

  const handleLyricsPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragStartRef.current = { x: event.clientX, y: event.clientY };
  };

  const handleLyricsPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const dragStart = dragStartRef.current;
    if (!dragStart) return;
    if (Math.abs(event.clientX - dragStart.x) > 6 || Math.abs(event.clientY - dragStart.y) > 6) {
      suppressNextLineActivationRef.current = true;
    }
  };

  const handleLyricsPointerEnd = () => {
    dragStartRef.current = null;
    if (suppressNextLineActivationRef.current) {
      window.setTimeout(() => {
        suppressNextLineActivationRef.current = false;
      }, 0);
    }
  };

  const handleLineActivation = (lineId: string, timeMs: number | null) => {
    if (suppressNextLineActivationRef.current) {
      suppressNextLineActivationRef.current = false;
      return;
    }
    if (timeMs === null || !onSeek) return;
    setPendingSeekLineId(lineId);
    onSeek(timeMs);
  };

  const scrollStyle = {
    paddingTop: isThreeLineView ? "clamp(1.25rem, 24%, 2.5rem)" : "clamp(2rem, 28%, 6.5rem)",
    paddingBottom: isThreeLineView ? "clamp(1.25rem, 24%, 2.5rem)" : "clamp(2rem, 28%, 6.5rem)",
    "--fade-size": isThreeLineView ? "1.5rem" : "2.75rem"
  } as CSSProperties;

  return (
    <section
      aria-label="歌词"
      className={`pointer-events-auto relative z-20 mx-auto flex w-full ${immersive || mobile ? "max-w-none" : "max-w-[min(100%,34rem)]"} ${immersive || mobile ? "flex-1 self-stretch" : "flex-none"} flex-col overflow-hidden ${sectionPaddingClass} ${frozen ? "" : "animate-fade-in"} ${panelHeightClass} ${className ?? ""}`}
      data-testid="room-lyrics-panel"
    >
      <div className="relative min-h-0 flex-1 overflow-hidden" data-testid="room-lyrics-lines">
        <div
          ref={scrollContainerRef}
          data-testid="room-lyrics-scroll"
          className={`room-lyrics-scroller ${mobile ? "hide-scrollbar" : "custom-scrollbar"} h-full touch-pan-y overflow-y-auto ${lyricScrollPaddingClass}`}
          style={scrollStyle}
          onPointerCancel={handleLyricsPointerEnd}
          onPointerDown={handleLyricsPointerDown}
          onPointerMove={handleLyricsPointerMove}
          onPointerUp={handleLyricsPointerEnd}
        >
          <div ref={startSentinelRef} aria-hidden="true" className="h-px w-full shrink-0" />
          {status === "loading" ? (
            <p className="flex h-full items-center justify-center text-sm text-foreground-muted">正在获取歌词…</p>
          ) : lines.length > 0 ? (
            <div className={`mx-auto flex min-h-full w-full flex-col justify-start ${alignmentClass} ${isThreeLineView ? "gap-2.5 py-1" : "gap-4 py-1 sm:gap-5 sm:py-2"}`}>
              {lines.map((line, index) => {
                const isActive = index === activeIndex;
                const isPendingSeek = !isActive && line.id === pendingSeekLineId;
                const canSeekLine = line.timeMs !== null && Boolean(onSeek);
                const displayWords = displayWordsByLine[index] ?? [];
                const translatedLine = translatedLinesByPrimary[index]?.text ?? null;
                const romanizedLine = romanizedLinesByPrimary[index]?.text ?? null;
                return (
                  <p
                    key={line.id}
                    ref={isActive ? activeLineRef : undefined}
                    aria-current={isActive ? "true" : undefined}
                    onClick={canSeekLine ? () => handleLineActivation(line.id, line.timeMs) : undefined}
                    onKeyDown={canSeekLine ? (event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        handleLineActivation(line.id, line.timeMs);
                      }
                    } : undefined}
                    role={canSeekLine ? "button" : undefined}
                    tabIndex={canSeekLine ? 0 : undefined}
                    data-testid="room-lyrics-line"
                    style={{ fontSize: `${getLyricFontSize({ isActive, visibleLines, fontScale })}rem` }}
                    className={[
                      "group/line room-lyrics-line relative flex w-full shrink-0 items-center break-words leading-[1.42] [text-wrap:balance]",
                      lineAlignmentClass,
                      canSeekLine ? "cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" : "",
                      isActive
                        ? "room-lyrics-line--active py-0.5 font-semibold"
                        : isPendingSeek
                          ? "room-lyrics-line--pending py-0.5 font-medium"
                          : "room-lyrics-line--inactive py-0.5 font-medium",
                      mobile
                        ? "max-w-none px-1"
                        : immersive
                          ? "max-w-[40rem]"
                          : "max-w-[30rem]",
                      frozen ? "" : "transition-[color,opacity] duration-250 ease-out"
                    ].filter(Boolean).join(" ")}
                  >
                    {canSeekLine && !isActive && align === "left" ? (
                      <span
                        aria-hidden="true"
                        className="room-lyrics-play-cue pointer-events-none absolute -left-4 top-1/2 -translate-y-1/2 opacity-0 transition-opacity duration-250 ease-out group-hover/line:opacity-100 hidden sm:inline-flex"
                      >
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                          <path d="M8 5v14l11-7z" />
                        </svg>
                      </span>
                    ) : null}
                    <span className="block w-full whitespace-pre-wrap">
                      {displayWords.length > 0 ? displayWords.map((word, wordIndex) => {
                        if (!isActive) {
                          return <span key={`${line.id}:word:${wordIndex}`} className="inline-block whitespace-pre">{word.text}</span>;
                        }

                        if (!word.text.trim()) {
                          return <span key={`${line.id}:word:${wordIndex}`} className="inline whitespace-pre opacity-[0.44]">{word.text}</span>;
                        }

                        const progress = getRoomLyricWordProgress(word, effectivePositionMs);
                        if (progress >= 1) {
                          return (
                            <span key={`${line.id}:word:${wordIndex}`} className="inline-block whitespace-pre opacity-100">
                              {word.text}
                            </span>
                          );
                        }
                        if (progress <= 0) {
                          return (
                            <span key={`${line.id}:word:${wordIndex}`} className="inline-block whitespace-pre opacity-[0.44]">
                              {word.text}
                            </span>
                          );
                        }

                        const fillPercent = `${(progress * 100).toFixed(1)}%`;
                        return (
                          <span
                            className="inline-block whitespace-pre"
                            key={`${line.id}:word:${wordIndex}`}
                            style={{
                              backgroundImage: `linear-gradient(to right, var(--lyric-active-ink, var(--foreground)) 0%, var(--lyric-active-ink, var(--foreground)) ${fillPercent}, color-mix(in oklab, var(--lyric-active-ink, var(--foreground)) 44%, transparent) ${fillPercent}, color-mix(in oklab, var(--lyric-active-ink, var(--foreground)) 44%, transparent) 100%)`,
                              backgroundClip: "text",
                              WebkitBackgroundClip: "text",
                              color: "transparent",
                              WebkitTextFillColor: "transparent",
                              WebkitBoxDecorationBreak: "clone",
                              boxDecorationBreak: "clone"
                            }}
                          >
                            {word.text}
                          </span>
                        );
                      }) : line.text}
                      {!isChineseLyrics && showTranslation && translatedLine && translatedLine !== line.text ? (
                        <span
                          className={`room-lyrics-sub mt-1 block font-normal leading-[1.45] ${
                            isActive
                              ? "room-lyrics-sub--active text-[max(13px,0.72em)]"
                              : "room-lyrics-sub--inactive text-xs"
                          }`}
                        >
                          {translatedLine}
                        </span>
                      ) : null}
                      {!isChineseLyrics && showRomanized && romanizedLine && romanizedLine !== line.text ? (
                        <span
                          className={`room-lyrics-sub mt-1 block font-normal leading-[1.45] ${
                            isActive
                              ? "room-lyrics-sub--romanized text-[max(12px,0.68em)]"
                              : "room-lyrics-sub--inactive text-xs"
                          }`}
                        >
                          {romanizedLine}
                        </span>
                      ) : null}
                    </span>
                  </p>
                );
              })}
            </div>
          ) : (
            <p className="flex h-full items-center justify-center text-sm text-foreground-muted">
              {status === "error" ? "歌词暂时不可用" : "暂无歌词"}
            </p>
          )}
          <div ref={endSentinelRef} aria-hidden="true" className="h-px w-full shrink-0" />
        </div>
      </div>

      {hasVisibleControls ? (
        <div
          data-lyrics-controls="true"
          className={`flex shrink-0 items-center gap-2 pt-2 ${
            align === "left" ? "justify-start pl-5 sm:pl-6" : "justify-center"
          }`}
        >
          {!isChineseLyrics && canToggleTranslation ? (
            <button
              aria-label={showTranslation ? "关闭翻译" : "开启翻译"}
              aria-pressed={showTranslation}
              className={`room-lyrics-control-btn inline-flex h-7 min-w-7 items-center justify-center rounded-full border-[0.5px] px-2 text-xs font-medium transition-colors duration-250 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35 cursor-pointer ${
                showTranslation ? "room-lyrics-control-btn--active" : ""
              }`}
              disabled={!canToggleTranslation}
              onClick={onToggleTranslation}
              title={showTranslation ? "关闭翻译" : "开启翻译"}
              type="button"
            >
              译
            </button>
          ) : null}
          {!isChineseLyrics && canToggleRomanized ? (
            <button
              aria-label={showRomanized ? "关闭罗马音" : "开启罗马音"}
              aria-pressed={showRomanized}
              className={`room-lyrics-control-btn inline-flex h-7 min-w-7 items-center justify-center rounded-full border-[0.5px] px-2 text-xs font-medium transition-colors duration-250 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35 cursor-pointer ${
                showRomanized ? "room-lyrics-control-btn--active" : ""
              }`}
              disabled={!canToggleRomanized}
              onClick={onToggleRomanized}
              title={showRomanized ? "关闭罗马音" : "开启罗马音"}
              type="button"
            >
              音
            </button>
          ) : null}
          {onOffsetChange ? (
            <div className="room-lyrics-offset-group inline-flex h-7 items-center rounded-full border-[0.5px] px-1">
              <button
                aria-label="歌词推迟 0.5 秒"
                className="room-lyrics-offset-btn inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-mono transition-colors duration-250 ease-out cursor-pointer"
                onClick={() => onOffsetChange(offsetMs - 500)}
                title="歌词推迟 0.5s"
                type="button"
              >
                -
              </button>
              <button
                aria-label="重置歌词时间"
                className={`room-lyrics-offset-btn min-w-[2.75rem] px-1 text-center text-xs font-mono tabular-nums transition-colors duration-250 ease-out cursor-pointer ${
                  offsetMs !== 0 ? "room-lyrics-offset-btn--modified font-semibold" : ""
                }`}
                onClick={() => onOffsetChange(0)}
                title={offsetMs !== 0 ? `已调整 ${(offsetMs / 1000).toFixed(1)}s，点击复位` : "歌词时间微调"}
                type="button"
              >
                {offsetMs !== 0 ? `${offsetMs > 0 ? "+" : ""}${(offsetMs / 1000).toFixed(1)}s` : "±0s"}
              </button>
              <button
                aria-label="歌词提前 0.5 秒"
                className="room-lyrics-offset-btn inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-mono transition-colors duration-250 ease-out cursor-pointer"
                onClick={() => onOffsetChange(offsetMs + 500)}
                title="歌词提前 0.5s"
                type="button"
              >
                +
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function getLyricFontSize(input: {
  isActive: boolean;
  visibleLines: number;
  fontScale: "small" | "medium" | "large";
}) {
  const base = input.isActive
    ? input.visibleLines === 7 ? 1.25 : input.visibleLines === 5 ? 1.35 : 1.2
    : input.visibleLines === 7 ? 0.9375 : input.visibleLines === 5 ? 0.95 : 0.9;
  const factor = input.fontScale === "small" ? 0.88 : input.fontScale === "large" ? 1.12 : 1;
  return base * factor;
}
