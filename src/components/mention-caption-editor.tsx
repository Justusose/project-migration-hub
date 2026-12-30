import { useEffect, useMemo, useRef, useState } from "react";
import { AtSign, Link2, Loader2, X } from "lucide-react";
import { fetchPageMentionsSearch } from "@/lib/meta-sync";
import {
  buildMentionNameMap,
  detectActiveMentionTrigger,
  displayCaptionWithMentionNames,
  extractFacebookPageIdentifier,
  extractRawMentionIds,
  loadRecentMentionPages,
  mergeMentionSuggestions,
  rememberMentionPage,
  serializeCaptionForPublish,
  type ActiveMentionTrigger,
  type PageMentionSuggestion,
} from "@/lib/page-mentions";

interface MentionCaptionEditorProps {
  id: string;
  ariaLabel?: string;
  /** Raw caption containing Meta `@[PAGE_ID]` tokens as the single source of truth. */
  value: string;
  onChange: (nextRawCaption: string) => void;
  rows?: number;
  maxLength?: number;
  placeholder?: string;
  /** Styling applied directly to the textarea (and matched by the highlight backdrop). */
  textareaClassName?: string;
  connectedPage?: { id: string; name: string; pictureUrl?: string } | null;
  /** Increment to programmatically focus the editor, insert `@`, and open the inline picker. */
  openTrigger?: number;
  showCounter?: boolean;
  onApprovalFlagChange?: (approved: boolean) => void;
  onMentionInserted?: (page: PageMentionSuggestion) => void;
}

function renderHighlightedCaption(displayText: string, nameMap: Record<string, string>) {
  const knownNames = Array.from(
    new Set(
      Object.values(nameMap)
        .map((n) => n.trim())
        .filter(Boolean),
    ),
  ).sort((a, b) => b.length - a.length);

  if (!displayText) return null;

  const parts: Array<{ text: string; isMention: boolean }> = [];
  const escapedNames = knownNames.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const tokenPattern =
    escapedNames.length > 0
      ? new RegExp(`(@\\[(?:\\d{5,25})\\]|@(?:${escapedNames.join("|")})(?=$|[\\s.,!?;:)'"\\]\\-]))`, "g")
      : /(@\[\d{5,25}\])/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(displayText)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ text: displayText.slice(lastIndex, match.index), isMention: false });
    }
    parts.push({ text: match[0], isMention: true });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < displayText.length) {
    parts.push({ text: displayText.slice(lastIndex), isMention: false });
  }

  return (
    <>
      {parts.map((part, idx) =>
        part.isMention ? (
          <mark
            key={idx}
            className="rounded-[4px] bg-[#E0F2FE] text-transparent ring-1 ring-[#BAE6FD]/80"
          >
            {part.text}
          </mark>
        ) : (
          <span key={idx}>{part.text}</span>
        ),
      )}
      {displayText.endsWith("\n") ? "\u200b" : null}
    </>
  );
}

function getSourceBadge(source: PageMentionSuggestion["source"]): string | null {
  if (source === "connected") return "Your Page";
  if (source === "url") return "Matched link";
  if (source === "recent") return "Recent";
  return null;
}

export function MentionCaptionEditor({
  id,
  ariaLabel = "Post caption",
  value,
  onChange,
  rows = 5,
  maxLength = 2200,
  placeholder,
  textareaClassName = "text-[15px] leading-relaxed",
  connectedPage,
  openTrigger = 0,
  showCounter = false,
  onApprovalFlagChange,
  onMentionInserted,
}: MentionCaptionEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const searchSeqRef = useRef(0);
  const lastTriggerRef = useRef(0);

  const [recentPages, setRecentPages] = useState<PageMentionSuggestion[]>(() =>
    loadRecentMentionPages(),
  );
  const [apiResults, setApiResults] = useState<PageMentionSuggestion[]>([]);
  const [knownNames, setKnownNames] = useState<Record<string, string>>(() => {
    const initial = loadRecentMentionPages();
    const pages = connectedPage
      ? [{ ...connectedPage, source: "connected" as const }, ...initial]
      : initial;
    return buildMentionNameMap(pages);
  });
  const [approvedFlag, setApprovedFlag] = useState<boolean | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [activeTrigger, setActiveTrigger] = useState<ActiveMentionTrigger | null>(null);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [showUrlFallback, setShowUrlFallback] = useState(false);
  const [pasteInput, setPasteInput] = useState("");
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);

  // Keep connectedPage mapped so its own @[PAGE_ID] renders cleanly
  useEffect(() => {
    if (!connectedPage?.id || !connectedPage.name) return;
    setKnownNames((prev) =>
      prev[connectedPage.id] === connectedPage.name
        ? prev
        : { ...prev, [connectedPage.id]: connectedPage.name },
    );
  }, [connectedPage]);

  const displayValue = useMemo(
    () => displayCaptionWithMentionNames(value, knownNames),
    [value, knownNames],
  );

  const connectedList = useMemo<PageMentionSuggestion[]>(
    () =>
      connectedPage?.id
        ? [{ id: connectedPage.id, name: connectedPage.name, pictureUrl: connectedPage.pictureUrl, source: "connected" }]
        : [],
    [connectedPage],
  );

  const mergedSuggestions = useMemo(() => {
    if (!activeTrigger) return [];
    const baseApi = [...connectedList, ...apiResults];
    return mergeMentionSuggestions(recentPages, baseApi, activeTrigger.query);
  }, [activeTrigger, apiResults, connectedList, recentPages]);

  const taggedIds = useMemo(() => extractRawMentionIds(value), [value]);

  // Close popover when clicking outside
  useEffect(() => {
    if (!activeTrigger) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setActiveTrigger(null);
        setPasteError(null);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [activeTrigger]);

  // Handle programmatic @Page button click
  useEffect(() => {
    if (openTrigger === 0 || openTrigger === lastTriggerRef.current) return;
    lastTriggerRef.current = openTrigger;
    const el = textareaRef.current;
    if (!el) return;

    el.focus();
    const curDisplay = displayCaptionWithMentionNames(value, knownNames);
    const start = el.selectionStart ?? curDisplay.length;
    const end = el.selectionEnd ?? curDisplay.length;
    const needsSpace = start > 0 && !/[\s([{"']/.test(curDisplay[start - 1]!);
    const insertion = needsSpace ? " @" : "@";
    const nextDisplay = curDisplay.slice(0, start) + insertion + curDisplay.slice(end);
    const nextCaret = start + insertion.length;
    const nextRaw = serializeCaptionForPublish(nextDisplay, knownNames);
    onChange(nextRaw);
    setActiveTrigger({ start: nextCaret - 1, end: nextCaret, query: "" });
    setHighlightedIdx(0);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    });
  }, [openTrigger, value, knownNames, onChange]);

  // Debounced Graph API Page search when user types @query
  useEffect(() => {
    if (!activeTrigger) return;
    const q = activeTrigger.query.trim();
    const seq = ++searchSeqRef.current;
    setHighlightedIdx(0);

    // Fetch immediately on empty query to get approval flag + connected Page info; debounce typed letters quickly
    const delay = q.length === 0 ? 0 : 150;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetchPageMentionsSearch(q);
        if (seq !== searchSeqRef.current) return;
        if (res.ok && res.data) {
          const suggestions: PageMentionSuggestion[] = res.data.pageSuggestions.map((p) => ({
            id: p.id,
            name: p.name,
            ...(p.category ? { category: p.category } : {}),
            ...(p.username ? { username: p.username } : {}),
            ...(p.pictureUrl ? { pictureUrl: p.pictureUrl } : {}),
            ...(p.source ? { source: p.source } : {}),
          }));
          setApiResults(suggestions);
          setKnownNames((prev) => buildMentionNameMap(suggestions, prev));
          setApprovedFlag(res.data.pageMentionsApproved);
          setSearchError(res.data.searchError ?? null);
          onApprovalFlagChange?.(res.data.pageMentionsApproved);
        }
      } finally {
        if (seq === searchSeqRef.current) {
          setSearching(false);
        }
      }
    }, delay);

    return () => window.clearTimeout(timer);
  }, [activeTrigger, onApprovalFlagChange]);

  const syncBackdropScroll = () => {
    if (textareaRef.current && backdropRef.current) {
      backdropRef.current.scrollTop = textareaRef.current.scrollTop;
      backdropRef.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  };

  const handleTextChange = (nextDisplay: string, caretPos: number) => {
    const nextRaw = serializeCaptionForPublish(nextDisplay, knownNames);
    onChange(nextRaw);
    const trigger = detectActiveMentionTrigger(nextDisplay, caretPos);
    setActiveTrigger(trigger);
    setPasteError(null);
  };

  const insertPage = (page: PageMentionSuggestion) => {
    const updatedNames = { ...knownNames, [page.id]: page.name };
    setKnownNames(updatedNames);
    setRecentPages(rememberMentionPage(page));

    const el = textareaRef.current;
    const curDisplay = displayValue;
    const trigger = activeTrigger;

    let nextDisplay: string;
    let nextCaret: number;
    const tagText = `@${page.name} `;

    if (trigger) {
      nextDisplay = curDisplay.slice(0, trigger.start) + tagText + curDisplay.slice(trigger.end);
      nextCaret = trigger.start + tagText.length;
    } else {
      const start = el?.selectionStart ?? curDisplay.length;
      const needsSpace = start > 0 && !/\s/.test(curDisplay[start - 1]!);
      const insert = (needsSpace ? " " : "") + tagText;
      nextDisplay = curDisplay.slice(0, start) + insert + curDisplay.slice(start);
      nextCaret = start + insert.length;
    }

    const nextRaw = serializeCaptionForPublish(nextDisplay, updatedNames);
    onChange(nextRaw);
    setActiveTrigger(null);
    setShowUrlFallback(false);
    setPasteInput("");
    setPasteError(null);
    onMentionInserted?.(page);

    window.requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextCaret, nextCaret);
        syncBackdropScroll();
      }
    });
  };

  const removeTaggedPage = (pageId: string) => {
    const re = new RegExp(`\\s*@\\[${pageId}\\]`, "g");
    const nextRaw = value.replace(re, "").replace(/^\s+/, "");
    onChange(nextRaw);
  };

  const handleResolveUrlOrId = async () => {
    const raw = pasteInput.trim();
    if (!raw) return;
    const identifier = extractFacebookPageIdentifier(raw);
    if (!identifier) {
      setPasteError("Paste a Facebook Page URL (e.g. facebook.com/shopname), @handle, or numeric ID.");
      return;
    }

    setPasteBusy(true);
    setPasteError(null);
    try {
      const res = await fetchPageMentionsSearch(raw);
      if (res.ok && res.data) {
        setApprovedFlag(res.data.pageMentionsApproved);
        onApprovalFlagChange?.(res.data.pageMentionsApproved);
        const match = res.data.pageSuggestions.find(
          (p) =>
            p.source === "url" ||
            p.id === identifier ||
            p.username?.toLowerCase() === identifier.toLowerCase(),
        );
        if (match) {
          insertPage(match);
          return;
        }
        // If user pasted a valid numeric Page ID, let them insert it directly as a fallback
        if (/^\d{5,25}$/.test(identifier)) {
          insertPage({ id: identifier, name: `Page ${identifier}`, source: "url" });
          return;
        }
        setPasteError(
          res.data.pageMentionsApproved
            ? "Could not find that Page via Meta. Try pasting its numeric Page ID instead."
            : "Meta Page lookup needs META_FEATURE_PAGE_MENTIONS_APPROVED=true, or paste the numeric Page ID.",
        );
      } else {
        setPasteError(res.error || "Could not look up that Facebook Page.");
      }
    } finally {
      setPasteBusy(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!activeTrigger || mergedSuggestions.length === 0) {
      if (e.key === "Escape" && activeTrigger) {
        e.preventDefault();
        setActiveTrigger(null);
      }
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIdx((idx) => (idx + 1) % mergedSuggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIdx((idx) => (idx - 1 + mergedSuggestions.length) % mergedSuggestions.length);
    } else if (e.key === "Enter" || e.key === "Tab") {
      const picked = mergedSuggestions[highlightedIdx];
      if (picked) {
        e.preventDefault();
        insertPage(picked);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      setActiveTrigger(null);
    }
  };

  const looksLikeUrlQuery = activeTrigger
    ? /^(?:https?:\/\/)?(?:www\.)?(?:facebook|fb)\.com\//i.test(activeTrigger.query.trim())
    : false;

  return (
    <div ref={containerRef} className="relative">
      {/* Native textarea layered cleanly over a transparent-text highlight mirror */}
      <div className="relative">
        <div
          ref={backdropRef}
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words border-0 p-0 text-transparent ${textareaClassName}`}
        >
          {renderHighlightedCaption(displayValue, knownNames)}
        </div>
        <textarea
          ref={textareaRef}
          id={id}
          aria-label={ariaLabel}
          rows={rows}
          maxLength={maxLength}
          placeholder={placeholder}
          value={displayValue}
          onChange={(e) => handleTextChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
          onClick={(e) => {
            const target = e.currentTarget;
            const trigger = detectActiveMentionTrigger(
              target.value,
              target.selectionStart ?? target.value.length,
            );
            setActiveTrigger(trigger);
          }}
          onKeyUp={(e) => {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
              const target = e.currentTarget;
              setActiveTrigger(
                detectActiveMentionTrigger(
                  target.value,
                  target.selectionStart ?? target.value.length,
                ),
              );
            }
          }}
          onKeyDown={handleKeyDown}
          onScroll={syncBackdropScroll}
          className={`relative z-10 w-full resize-y border-0 bg-transparent p-0 text-[#16132B] caret-[#16132B] placeholder:text-[#7B7699] focus:outline-none ${textareaClassName}`}
        />
      </div>

      {/* Inline Facebook-style @Page dropdown */}
      {activeTrigger && (
        <div
          role="listbox"
          aria-label="Mention a Facebook Page"
          className="absolute left-0 right-0 z-30 mt-1.5 overflow-hidden rounded-xl border border-[#D9D3F5] bg-white shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#EFECF9] bg-[#FAF9FE] px-3 py-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#16132B]">
              <AtSign size={12} className="text-[#0284C7]" aria-hidden="true" />
              {looksLikeUrlQuery
                ? "Looking up Facebook Page link…"
                : activeTrigger.query
                  ? `Searching Pages for “${activeTrigger.query}”`
                  : "Tag a Facebook Page"}
            </span>
            <div className="flex items-center gap-2">
              {searching && (
                <Loader2 size={12} className="animate-spin text-[#6039F5]" aria-hidden="true" />
              )}
              <button
                type="button"
                onClick={() => setActiveTrigger(null)}
                className="text-[11px] font-semibold text-[#524E6E] hover:text-[#16132B]"
              >
                Close
              </button>
            </div>
          </div>

          {approvedFlag === false && (
            <p className="border-b border-[#F5D0A9] bg-[#FFFBEB] px-3 py-1.5 text-[11px] text-[#7A4A00]">
              Live Page mentions require{" "}
              <code className="font-mono text-[10px]">META_FEATURE_PAGE_MENTIONS_APPROVED=true</code>{" "}
              on the server (pending Meta Page Mentions approval).
            </p>
          )}

          {searchError && approvedFlag !== false && (
            <p className="border-b border-[#F5D0A9] bg-[#FFFBEB] px-3 py-1.5 text-[11px] text-[#7A4A00]">
              Facebook Page search returned: {searchError}
            </p>
          )}

          {mergedSuggestions.length > 0 ? (
            <ul className="max-h-56 overflow-y-auto py-1">
              {mergedSuggestions.map((page, idx) => {
                const badge = getSourceBadge(page.source);
                const selected = idx === highlightedIdx;
                return (
                  <li key={page.id} role="option" aria-selected={selected}>
                    <button
                      type="button"
                      onMouseEnter={() => setHighlightedIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        insertPage(page);
                      }}
                      className={`flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors ${
                        selected ? "bg-[#F0F9FF]" : "hover:bg-[#F7F6FC]"
                      }`}
                    >
                      {page.pictureUrl ? (
                        <img
                          src={page.pictureUrl}
                          alt=""
                          className="h-7 w-7 shrink-0 rounded-full border border-[#E5E2F5] object-cover"
                        />
                      ) : (
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#E0F2FE] text-[11px] font-bold text-[#0369A1]">
                          {page.name.slice(0, 1).toUpperCase()}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-[#16132B]">
                            {page.name}
                          </span>
                          {badge && (
                            <span className="shrink-0 rounded bg-[#F2EEFE] px-1.5 py-0.5 text-[10px] font-semibold text-[#4C26DC]">
                              {badge}
                            </span>
                          )}
                        </div>
                        <div className="truncate text-[11px] text-[#7B7699]">
                          {page.username ? `@${page.username}` : `ID ${page.id}`}
                          {page.category ? ` · ${page.category}` : ""}
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="px-3 py-3 text-xs text-[#524E6E]">
              {searching
                ? "Searching Facebook Pages…"
                : activeTrigger.query
                  ? "No matching Facebook Pages found. Keep typing—or note Meta only allows searching public Pages, not personal profiles."
                  : "Start typing a Facebook Page name to search and click to tag."}
            </div>
          )}

          {/* Optional tucked link/ID fallback */}
          <div className="border-t border-[#EFECF9] bg-[#FAF9FE] px-3 py-1.5">
            {!showUrlFallback ? (
              <div className="flex items-center justify-between gap-2 text-[11px] text-[#7B7699]">
                <span>Public Pages only (Meta blocks personal profile search)</span>
                <button
                  type="button"
                  onClick={() => setShowUrlFallback(true)}
                  className="shrink-0 font-semibold text-[#4C26DC] hover:underline"
                >
                  Add by link instead
                </button>
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-1.5">
                  <Link2 size={13} className="shrink-0 text-[#7B7699]" aria-hidden="true" />
                  <input
                    type="text"
                    value={pasteInput}
                    onChange={(e) => {
                      setPasteInput(e.target.value);
                      setPasteError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleResolveUrlOrId();
                      }
                    }}
                    placeholder="Paste facebook.com/page-name or Page ID…"
                    className="min-h-[30px] flex-1 rounded-md border border-[#D9D3F5] bg-white px-2 text-xs text-[#16132B] placeholder:text-[#7B7699] focus:border-[#6039F5] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={pasteBusy || !pasteInput.trim()}
                    onClick={() => void handleResolveUrlOrId()}
                    className="btn btn-ghost btn-sm h-[30px] px-2.5 text-[11px] disabled:opacity-50"
                  >
                    {pasteBusy ? "Finding…" : "Add"}
                  </button>
                </div>
                {pasteError && <p className="mt-1 text-[11px] text-[#B42318]">{pasteError}</p>}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tagged Pages summary pills + character counter */}
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {taggedIds.length > 0 && (
            <>
              <span className="text-[11px] font-medium text-[#7B7699]">Tagged:</span>
              {taggedIds.map((pid) => {
                const label = knownNames[pid] || `Page ${pid}`;
                return (
                  <span
                    key={pid}
                    className="inline-flex items-center gap-1 rounded-md border border-[#BAE6FD] bg-[#F0F9FF] px-2 py-0.5 text-[11px] font-semibold text-[#0369A1]"
                  >
                    <AtSign size={10} aria-hidden="true" />
                    <span>{label}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${label} mention`}
                      onClick={() => removeTaggedPage(pid)}
                      className="ml-0.5 rounded-full text-[#0369A1]/70 hover:text-[#0369A1]"
                    >
                      <X size={10} />
                    </button>
                  </span>
                );
              })}
            </>
          )}
        </div>
        {showCounter && (
          <span className="ml-auto text-[11px] font-medium text-[#7B7699] tabular-nums">
            {displayValue.length.toLocaleString()} / {maxLength.toLocaleString()}
          </span>
        )}
      </div>
    </div>
  );
}
