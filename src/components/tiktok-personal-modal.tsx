import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  BadgeCheck,
  CheckCircle2,
  ExternalLink,
  Film,
  Loader2,
  MessageSquare,
  Music2,
  RefreshCw,
  Send,
  ShieldCheck,
  UserCheck,
  X,
} from "lucide-react";
import {
  INTENT_CATEGORY_META,
  formatRelativeLeadAge,
  normalizeHandle,
  type SocialLeadRecord,
  type SocialLeadStatus,
} from "@/lib/social-leads";
import {
  isSafeHttpOrLocalUrl,
  type TikTokPersonalOverviewResponse,
  type TikTokPersonalVideo,
  type TikTokPublicChannelSlot,
} from "@/lib/storefront-types";
import {
  fetchPersonalTikTokOverview,
  fetchPersonalTikTokPublishStatus,
  fetchSocialLeadsWorkspace,
  ingestManualSocialComment,
  publishPersonalTikTokVideo,
  refreshPersonalTikTokSession,
} from "@/lib/storefront-sync";

interface TikTokPersonalModalProps {
  open: boolean;
  slot?: TikTokPublicChannelSlot | undefined;
  onClose: () => void;
  onSwitchOrReauthorize: () => Promise<void>;
  onRequestDisconnect: () => void;
  onOpenBusinessConnect?: (() => void) | undefined;
  onRefreshChannels: () => Promise<void>;
  onToast: (msg: string) => void;
}

const CAPABILITY_LABELS: Record<string, string> = {
  "user.info.basic": "Basic profile",
  "user.info.profile": "Bio & deep link",
  "user.info.stats": "Creator stats",
  "video.list": "Video catalog",
  "video.publish": "Direct publish",
  "video.upload": "Send to drafts",
};

const PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: "Everyone (Public)",
  MUTUAL_FOLLOW_FRIENDS: "Friends (Mutual followers)",
  FOLLOWER_OF_CREATOR: "Followers only",
  SELF_ONLY: "Only me (Private)",
};

const LEAD_STATUS_LABELS: Record<SocialLeadStatus, string> = {
  pending: "Pending reply",
  replied_dm: "Replied via DM",
  replied_public: "Replied publicly",
  converted: "Saved customer",
  dismissed: "Dismissed",
};

function formatCompactCount(val?: number): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "—";
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return val.toLocaleString("en-US");
}

function formatDuration(sec?: number): string {
  if (!sec || !Number.isFinite(sec)) return "";
  const mins = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${mins}:${rem.toString().padStart(2, "0")}`;
}

export function TikTokPersonalModal({
  open,
  slot,
  onClose,
  onSwitchOrReauthorize,
  onRequestDisconnect,
  onOpenBusinessConnect,
  onRefreshChannels,
  onToast,
}: TikTokPersonalModalProps) {
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshingSession, setRefreshingSession] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [overview, setOverview] = useState<TikTokPersonalOverviewResponse | null>(null);
  const [videos, setVideos] = useState<TikTokPersonalVideo[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [brokenMediaUrls, setBrokenMediaUrls] = useState<Record<string, boolean>>({});

  // Per-video Comments & Leads state
  const [tiktokLeads, setTiktokLeads] = useState<SocialLeadRecord[]>([]);
  const [loadingLeads, setLoadingLeads] = useState(false);
  const [selectedVideo, setSelectedVideo] = useState<TikTokPersonalVideo | null>(null);
  const [commenterHandle, setCommenterHandle] = useState("");
  const [commenterName, setCommenterName] = useState("");
  const [commentText, setCommentText] = useState("");
  const [submittingComment, setSubmittingComment] = useState(false);
  const [commentFeedback, setCommentFeedback] = useState<{
    kind: "saved" | "filtered" | "error";
    message: string;
  } | null>(null);

  // Content Posting API v2 form state
  const [activeSection, setActiveSection] = useState<"videos" | "publish">("videos");
  const [publishMode, setPublishMode] = useState<"inbox_draft" | "direct">("inbox_draft");
  const [videoUrl, setVideoUrl] = useState("");
  const [videoTitle, setVideoTitle] = useState("");
  const [privacyLevel, setPrivacyLevel] = useState<
    "PUBLIC_TO_EVERYONE" | "MUTUAL_FOLLOW_FRIENDS" | "FOLLOWER_OF_CREATOR" | "SELF_ONLY"
  >("SELF_ONLY");
  const [disableComment, setDisableComment] = useState(false);
  const [disableDuet, setDisableDuet] = useState(false);
  const [disableStitch, setDisableStitch] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [lastPublishId, setLastPublishId] = useState<string | null>(null);
  const [publishStatusResult, setPublishStatusResult] = useState<{
    status?: string | undefined;
    failReason?: string | undefined;
    publicPostIds?: string[] | undefined;
  } | null>(null);
  const [checkingPublishStatus, setCheckingPublishStatus] = useState(false);

  const loadOverview = useCallback(async (cursor?: number) => {
    if (cursor) {
      setLoadingMore(true);
    } else {
      setLoading(true);
      setLoadError(null);
    }
    try {
      const res = await fetchPersonalTikTokOverview(cursor);
      if (res.error || !res.data) {
        setLoadError(res.error || "Could not load Personal TikTok details.");
        return;
      }
      const next = res.data;
      setOverview(next);
      setVideos((prev) => {
        if (!cursor) return next.videos;
        const seen = new Set(prev.map((v) => v.id));
        return [...prev, ...next.videos.filter((v) => !seen.has(v.id))];
      });
      const options = next.creatorInfo?.privacyLevelOptions;
      if (!cursor && options && options.length > 0) {
        const defaultOpt = options.includes("SELF_ONLY") ? "SELF_ONLY" : options[0];
        if (
          defaultOpt === "PUBLIC_TO_EVERYONE" ||
          defaultOpt === "MUTUAL_FOLLOW_FRIENDS" ||
          defaultOpt === "FOLLOWER_OF_CREATOR" ||
          defaultOpt === "SELF_ONLY"
        ) {
          setPrivacyLevel(defaultOpt);
        }
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  const loadTikTokLeads = useCallback(async () => {
    setLoadingLeads(true);
    try {
      const workspace = await fetchSocialLeadsWorkspace(false);
      setTiktokLeads(workspace.leads.filter((lead) => lead.platform === "tiktok"));
    } catch {
      // Non-blocking: failing to fetch Social Leads must never prevent managing Personal TikTok
    } finally {
      setLoadingLeads(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setLastPublishId(null);
    setPublishStatusResult(null);
    setSelectedVideo(null);
    setCommentFeedback(null);
    setActiveSection("videos");
    void loadOverview();
    void loadTikTokLeads();
  }, [open, loadOverview, loadTikTokLeads]);

  const leadsByPostId = useMemo(() => {
    const grouped = new Map<string, SocialLeadRecord[]>();
    for (const lead of tiktokLeads) {
      const list = grouped.get(lead.postId) ?? [];
      list.push(lead);
      grouped.set(lead.postId, list);
    }
    return grouped;
  }, [tiktokLeads]);

  if (!open) return null;

  const displayName =
    overview?.displayName ||
    slot?.displayName ||
    (slot?.username ? `@${slot.username}` : "TikTok Creator");
  const username = overview?.username || slot?.username;
  const avatarUrl = overview?.avatarUrl || slot?.avatarUrl;
  const bioDescription = overview?.bioDescription ?? slot?.bioDescription;
  const profileDeepLink = overview?.profileDeepLink || slot?.profileDeepLink;
  const isVerified = overview?.isVerified ?? slot?.isVerified;
  const stats = overview?.stats ?? slot?.stats;
  const scopes = overview?.scopes ?? slot?.scopes ?? [];
  const tokenExpiresAt = overview?.tokenExpiresAt || slot?.tokenExpiresAt;
  const hasAccessToken = overview?.hasAccessToken ?? slot?.hasAccessToken ?? false;
  const hasRefreshToken = overview?.hasRefreshToken ?? slot?.hasRefreshToken ?? false;
  const connectionMode = overview?.connectionMode ?? slot?.connectionMode;

  const canPublishDirect = scopes.includes("video.publish");
  const canPublishDraft = scopes.includes("video.upload");
  const privacyOptions =
    overview?.creatorInfo?.privacyLevelOptions &&
    overview.creatorInfo.privacyLevelOptions.length > 0
      ? overview.creatorInfo.privacyLevelOptions
      : ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"];

  const selectedVideoLeads = selectedVideo ? (leadsByPostId.get(selectedVideo.id) ?? []) : [];

  function markMediaBroken(url: string) {
    setBrokenMediaUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
  }

  async function handleRefreshSession() {
    setRefreshingSession(true);
    try {
      const res = await refreshPersonalTikTokSession();
      if (res.error) {
        onToast(res.error);
        return;
      }
      onToast("Personal TikTok session refreshed.");
      await Promise.all([onRefreshChannels(), loadOverview()]);
    } finally {
      setRefreshingSession(false);
    }
  }

  async function handleSwitchAccount() {
    setSwitchingAccount(true);
    try {
      await onSwitchOrReauthorize();
    } finally {
      setSwitchingAccount(false);
    }
  }

  async function handleLogVideoComment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedVideo) return;
    const cleanHandle = commenterHandle.trim();
    const cleanComment = commentText.trim();
    if (!cleanHandle || !cleanComment) {
      setCommentFeedback({
        kind: "error",
        message: "Enter both the commenter @handle and their comment text.",
      });
      return;
    }

    setSubmittingComment(true);
    setCommentFeedback(null);
    try {
      const safeMediaUrl =
        selectedVideo.coverImageUrl && isSafeHttpOrLocalUrl(selectedVideo.coverImageUrl)
          ? selectedVideo.coverImageUrl
          : undefined;
      const res = await ingestManualSocialComment({
        platform: "tiktok",
        commenterHandle: normalizeHandle(cleanHandle),
        ...(commenterName.trim() ? { commenterName: commenterName.trim() } : {}),
        commentText: cleanComment,
        postId: selectedVideo.id,
        postCaption: selectedVideo.title || selectedVideo.videoDescription || "TikTok video",
        ...(safeMediaUrl ? { postMediaUrl: safeMediaUrl } : {}),
      });

      if (res.error) {
        setCommentFeedback({ kind: "error", message: res.error });
        return;
      }

      if (res.stored && res.lead) {
        const savedLead = res.lead;
        setTiktokLeads((prev) => [savedLead, ...prev.filter((item) => item.id !== savedLead.id)]);
        setCommenterHandle("");
        setCommenterName("");
        setCommentText("");
        const intentLabel = INTENT_CATEGORY_META[savedLead.intentCategory].label;
        setCommentFeedback({
          kind: "saved",
          message: `Saved as ${intentLabel} lead on this video and synced to Social Leads.`,
        });
        onToast("Buying-intent lead saved to Social Leads.");
        return;
      }

      setCommentFeedback({
        kind: "filtered",
        message: `Filtered as ${res.suppressedLabel || "non-buying comment"} — only buying-intent comments (price, purchase, delivery, size/stock, wholesale) are saved to Social Leads.`,
      });
    } finally {
      setSubmittingComment(false);
    }
  }

  async function handleSubmitVideo(e: React.FormEvent) {
    e.preventDefault();
    const cleanUrl = videoUrl.trim();
    if (!cleanUrl.startsWith("https://")) {
      onToast("Provide a public HTTPS video URL (MP4/WebM) for TikTok to pull.");
      return;
    }
    setPublishing(true);
    setPublishStatusResult(null);
    try {
      const res = await publishPersonalTikTokVideo({
        mode: publishMode,
        videoUrl: cleanUrl,
        ...(videoTitle.trim() ? { title: videoTitle.trim() } : {}),
        ...(publishMode === "direct"
          ? {
              privacyLevel,
              disableComment,
              disableDuet,
              disableStitch,
            }
          : {}),
      });
      if (res.error || !res.publishId) {
        onToast(res.error || "Could not submit video to TikTok.");
        return;
      }
      setLastPublishId(res.publishId);
      onToast(
        publishMode === "inbox_draft"
          ? "Video sent to your TikTok Drafts / Inbox notifications."
          : "Video submitted for direct publishing on TikTok.",
      );
    } finally {
      setPublishing(false);
    }
  }

  async function handleCheckPublishStatus() {
    if (!lastPublishId) return;
    setCheckingPublishStatus(true);
    try {
      const res = await fetchPersonalTikTokPublishStatus(lastPublishId);
      if (res.error) {
        onToast(res.error);
        return;
      }
      setPublishStatusResult({
        status: res.status,
        failReason: res.failReason,
        publicPostIds: res.publicPostIds,
      });
    } finally {
      setCheckingPublishStatus(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Manage Personal / Creator TikTok Account"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92vh] w-full max-w-[700px] overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-5 sm:p-6 shadow-xl"
      >
        {/* Top Modal Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#F2EEFE] pb-4">
          <div className="flex min-w-0 items-center gap-3.5">
            {avatarUrl && isSafeHttpOrLocalUrl(avatarUrl) && !brokenMediaUrls[avatarUrl] ? (
              <img
                src={avatarUrl}
                alt={displayName}
                referrerPolicy="no-referrer"
                onError={() => markMediaBroken(avatarUrl)}
                className="h-12 w-12 shrink-0 rounded-full border border-[#E5E2F5] object-cover"
              />
            ) : (
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#16132B] text-white">
                <Music2 size={20} aria-hidden="true" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <h3 className="truncate text-lg font-bold text-[#16132B]">{displayName}</h3>
                {isVerified && (
                  <BadgeCheck
                    size={16}
                    className="shrink-0 text-[#6039F5]"
                    aria-label="Verified TikTok account"
                  />
                )}
                <span className="text-xs font-semibold text-[#4C26DC]">
                  Personal / Creator (Login Kit v2)
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#524E6E]">
                {username && <span className="font-medium text-[#28234A]">@{username}</span>}
                {username && <span aria-hidden="true">·</span>}
                <span>
                  {connectionMode === "easy" && !hasAccessToken
                    ? "Public @handle linked"
                    : "Authorized via TikTok Open API v2"}
                </span>
                {profileDeepLink && isSafeHttpOrLocalUrl(profileDeepLink) && (
                  <>
                    <span aria-hidden="true">·</span>
                    <a
                      href={profileDeepLink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-[#6039F5] hover:underline"
                    >
                      <span>Open profile</span>
                      <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  </>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={18} />
          </button>
        </div>

        {/* Bio & Creator Stats */}
        <div className="mt-4 space-y-4">
          {bioDescription && (
            <p className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3.5 py-2.5 text-xs leading-relaxed text-[#28234A]">
              {bioDescription}
            </p>
          )}

          {stats && (
            <div className="grid grid-cols-2 divide-y divide-[#E5E2F5] rounded-xl border border-[#E5E2F5] bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0">
              <div className="p-3">
                <p className="text-[11px] font-medium text-[#524E6E]">Followers</p>
                <p className="mt-0.5 text-base font-bold text-[#16132B] tabular-nums">
                  {formatCompactCount(stats.followerCount)}
                </p>
              </div>
              <div className="p-3">
                <p className="text-[11px] font-medium text-[#524E6E]">Following</p>
                <p className="mt-0.5 text-base font-bold text-[#16132B] tabular-nums">
                  {formatCompactCount(stats.followingCount)}
                </p>
              </div>
              <div className="p-3">
                <p className="text-[11px] font-medium text-[#524E6E]">Total Likes</p>
                <p className="mt-0.5 text-base font-bold text-[#16132B] tabular-nums">
                  {formatCompactCount(stats.likesCount)}
                </p>
              </div>
              <div className="p-3">
                <p className="text-[11px] font-medium text-[#524E6E]">Videos</p>
                <p className="mt-0.5 text-base font-bold text-[#16132B] tabular-nums">
                  {formatCompactCount(stats.videoCount)}
                </p>
              </div>
            </div>
          )}

          {/* Session & Permissions Card */}
          <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#16132B]">
                <ShieldCheck size={15} className="text-[#6039F5]" aria-hidden="true" />
                <span>Login Kit Session &amp; Granted Scopes</span>
              </div>
              {tokenExpiresAt && (
                <span className="text-[11px] text-[#524E6E] tabular-nums">
                  Access token expires {new Date(tokenExpiresAt).toLocaleString()}
                </span>
              )}
            </div>

            {scopes.length > 0 && (
              <p className="mt-2 text-xs leading-relaxed text-[#28234A]">
                {scopes.map((scope, idx) => (
                  <span key={scope}>
                    {idx > 0 && <span className="mx-1.5 text-[#9B94B8]">·</span>}
                    <span className="font-medium">{CAPABILITY_LABELS[scope] ?? scope}</span>{" "}
                    <span className="font-mono text-[11px] text-[#524E6E]">({scope})</span>
                  </span>
                ))}
              </p>
            )}

            <div className="mt-3.5 flex flex-wrap items-center gap-2">
              {hasRefreshToken && (
                <button
                  type="button"
                  disabled={refreshingSession}
                  onClick={() => void handleRefreshSession()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE] disabled:opacity-60"
                >
                  {refreshingSession ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw size={14} aria-hidden="true" />
                  )}
                  <span>Refresh session</span>
                </button>
              )}

              <button
                type="button"
                disabled={switchingAccount}
                onClick={() => void handleSwitchAccount()}
                className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
              >
                {switchingAccount ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <UserCheck size={14} aria-hidden="true" />
                )}
                <span>Switch account / Re-authorize scopes</span>
              </button>

              <button
                type="button"
                onClick={onRequestDisconnect}
                className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#E5B8B2] bg-white px-3 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
              >
                <span>Revoke &amp; Disconnect</span>
              </button>
            </div>
          </div>

          {/* Note separating Personal vs Business */}
          <p className="text-xs text-[#524E6E]">
            Personal / Creator accounts use TikTok Open API v2 independently and never affect or
            depend on your TikTok Business API connection.
          </p>

          {/* Section Switcher: Creator Videos | Post Video */}
          <div className="flex items-center gap-2 border-b border-[#E5E2F5] pb-2">
            <button
              type="button"
              onClick={() => setActiveSection("videos")}
              className={`inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition-colors ${
                activeSection === "videos"
                  ? "bg-[#16132B] text-white"
                  : "text-[#524E6E] hover:bg-[#F7F6FC]"
              }`}
            >
              <Film size={14} aria-hidden="true" />
              <span className="tabular-nums">Creator Videos ({videos.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedVideo(null);
                setActiveSection("publish");
              }}
              className={`inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition-colors ${
                activeSection === "publish"
                  ? "bg-[#16132B] text-white"
                  : "text-[#524E6E] hover:bg-[#F7F6FC]"
              }`}
            >
              <Send size={14} aria-hidden="true" />
              <span>Post / Draft Video</span>
            </button>
          </div>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-[#524E6E]">
              <Loader2 size={18} className="animate-spin text-[#6039F5]" />
              <span>Syncing Personal TikTok profile &amp; videos…</span>
            </div>
          ) : loadError ? (
            <div className="rounded-xl border border-[#F5D0A9] bg-[#FFFBEB] p-4 text-xs text-[#7A4A00]">
              {loadError}
            </div>
          ) : activeSection === "videos" ? (
            selectedVideo ? (
              /* Per-Video Comments & Leads Workspace */
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedVideo(null);
                      setCommentFeedback(null);
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                  >
                    <ArrowLeft size={14} aria-hidden="true" />
                    <span>Back to all videos</span>
                  </button>

                  {selectedVideo.shareUrl && isSafeHttpOrLocalUrl(selectedVideo.shareUrl) && (
                    <a
                      href={selectedVideo.shareUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#6039F5] hover:bg-[#F7F6FC]"
                    >
                      <span>Open comments on TikTok</span>
                      <ExternalLink size={13} aria-hidden="true" />
                    </a>
                  )}
                </div>

                {/* Video Summary Row */}
                <div className="flex gap-3.5 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5">
                  {selectedVideo.coverImageUrl &&
                  isSafeHttpOrLocalUrl(selectedVideo.coverImageUrl) &&
                  !brokenMediaUrls[selectedVideo.coverImageUrl] ? (
                    <img
                      src={selectedVideo.coverImageUrl}
                      alt={selectedVideo.title || "Selected TikTok video cover"}
                      referrerPolicy="no-referrer"
                      onError={() => markMediaBroken(selectedVideo.coverImageUrl!)}
                      className="h-20 w-14 shrink-0 rounded-lg border border-[#E5E2F5] object-cover"
                    />
                  ) : (
                    <div className="flex h-20 w-14 shrink-0 items-center justify-center rounded-lg bg-[#16132B] text-white">
                      <Film size={16} aria-hidden="true" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-[#16132B]">
                      {selectedVideo.title ||
                        selectedVideo.videoDescription ||
                        "Untitled TikTok video"}
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#524E6E] tabular-nums">
                      <span>{formatCompactCount(selectedVideo.commentCount)} TikTok comments</span>
                      {selectedVideo.viewCount !== undefined && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatCompactCount(selectedVideo.viewCount)} views</span>
                        </>
                      )}
                      {selectedVideo.likeCount !== undefined && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatCompactCount(selectedVideo.likeCount)} likes</span>
                        </>
                      )}
                      {selectedVideo.duration ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatDuration(selectedVideo.duration)}</span>
                        </>
                      ) : null}
                    </p>
                    <p className="mt-1.5 text-xs font-semibold text-[#4C26DC] tabular-nums">
                      {selectedVideoLeads.length}{" "}
                      {selectedVideoLeads.length === 1 ? "saved lead" : "saved leads"} in Selliboo
                    </p>
                  </div>
                </div>

                {/* 1-Click Inline Comment Capture Form */}
                <form
                  onSubmit={(e) => void handleLogVideoComment(e)}
                  className="space-y-3 rounded-xl border border-[#E5E2F5] bg-white p-4"
                >
                  <div>
                    <h4 className="text-xs font-bold text-[#16132B]">Add comment from TikTok</h4>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-[#524E6E]">
                      Personal / Creator accounts share total comment counts from TikTok. Copy any
                      buyer comment from TikTok here — Selliboo tags it to this video and scores
                      buying intent automatically.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="tiktok-personal-comment-handle"
                        className="block text-[11px] font-semibold text-[#16132B]"
                      >
                        Commenter @handle
                      </label>
                      <input
                        id="tiktok-personal-comment-handle"
                        type="text"
                        required
                        placeholder="@chidinma.lagos"
                        value={commenterHandle}
                        onChange={(e) => setCommenterHandle(e.target.value)}
                        className="mt-1 min-h-[40px] w-full rounded-lg border border-[#C6C0DE] px-3 text-xs text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-2 focus:ring-[#6039F5]/20"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="tiktok-personal-comment-name"
                        className="block text-[11px] font-semibold text-[#16132B]"
                      >
                        Commenter name (optional)
                      </label>
                      <input
                        id="tiktok-personal-comment-name"
                        type="text"
                        placeholder="Chidinma"
                        value={commenterName}
                        onChange={(e) => setCommenterName(e.target.value)}
                        className="mt-1 min-h-[40px] w-full rounded-lg border border-[#C6C0DE] px-3 text-xs text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-2 focus:ring-[#6039F5]/20"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="tiktok-personal-comment-text"
                      className="block text-[11px] font-semibold text-[#16132B]"
                    >
                      Comment text from TikTok
                    </label>
                    <textarea
                      id="tiktok-personal-comment-text"
                      rows={2}
                      required
                      placeholder="How much is this and do you deliver to Lekki?"
                      value={commentText}
                      onChange={(e) => setCommentText(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#C6C0DE] px-3 py-2 text-xs text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-2 focus:ring-[#6039F5]/20"
                    />
                  </div>

                  {commentFeedback && (
                    <div
                      className={`rounded-lg border px-3 py-2 text-xs ${
                        commentFeedback.kind === "saved"
                          ? "border-[#BBF7D0] bg-[#ECFDF5] text-[#065F46]"
                          : commentFeedback.kind === "filtered"
                            ? "border-[#F5D0A9] bg-[#FFFBEB] text-[#7A4A00]"
                            : "border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]"
                      }`}
                    >
                      {commentFeedback.message}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="submit"
                      disabled={submittingComment || !commenterHandle.trim() || !commentText.trim()}
                      className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                    >
                      {submittingComment ? (
                        <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <MessageSquare size={14} aria-hidden="true" />
                      )}
                      <span>
                        {submittingComment ? "Saving comment…" : "Detect intent & save lead"}
                      </span>
                    </button>

                    <Link
                      to="/social-leads"
                      onClick={onClose}
                      className="inline-flex min-h-[40px] items-center gap-1 whitespace-nowrap text-xs font-semibold text-[#6039F5] hover:underline"
                    >
                      <span>Open full Social Leads inbox</span>
                      <ExternalLink size={12} aria-hidden="true" />
                    </Link>
                  </div>
                </form>

                {/* Saved Leads on This Video */}
                <div className="rounded-xl border border-[#E5E2F5] bg-white">
                  <div className="flex items-center justify-between border-b border-[#E5E2F5] px-4 py-3">
                    <h4 className="text-xs font-bold text-[#16132B] tabular-nums">
                      Saved Leads on This Video ({selectedVideoLeads.length})
                    </h4>
                    {loadingLeads && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[#524E6E]">
                        <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                        <span>Refreshing…</span>
                      </span>
                    )}
                  </div>

                  {selectedVideoLeads.length === 0 ? (
                    <p className="px-4 py-5 text-xs text-[#524E6E]">
                      No buying-intent comments saved for this video yet. Use the form above after
                      checking your TikTok comments.
                    </p>
                  ) : (
                    <ul className="divide-y divide-[#E5E2F5]">
                      {selectedVideoLeads.map((lead) => {
                        const intentMeta = INTENT_CATEGORY_META[lead.intentCategory];
                        return (
                          <li
                            key={lead.id}
                            className="flex flex-wrap items-start justify-between gap-3 px-4 py-3"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                                <span className="font-semibold text-[#16132B]">
                                  {lead.commenterHandle}
                                </span>
                                {lead.commenterName && (
                                  <span className="text-[#524E6E]">({lead.commenterName})</span>
                                )}
                                <span className="text-[#9B94B8]" aria-hidden="true">
                                  ·
                                </span>
                                <span className="text-[#524E6E] tabular-nums">
                                  {formatRelativeLeadAge(lead.createdAt)}
                                </span>
                                <span className="text-[#9B94B8]" aria-hidden="true">
                                  ·
                                </span>
                                <span className={`font-semibold ${intentMeta.accentText}`}>
                                  {intentMeta.label}
                                </span>
                                <span className="text-[#9B94B8]" aria-hidden="true">
                                  ·
                                </span>
                                <span className="text-[#524E6E]">
                                  {LEAD_STATUS_LABELS[lead.status]}
                                </span>
                              </div>
                              <p className="mt-1 text-xs leading-relaxed text-[#28234A]">
                                &ldquo;{lead.commentText}&rdquo;
                              </p>
                            </div>

                            <Link
                              to="/social-leads"
                              onClick={onClose}
                              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#E5E2F5] px-2.5 text-[11px] font-semibold text-[#6039F5] hover:bg-[#F7F6FC]"
                            >
                              <span>Reply in Social Leads</span>
                              <ExternalLink size={11} aria-hidden="true" />
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {/* $0 Free Business Account Upgrade Tip */}
                <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 text-xs text-[#28234A]">
                  <p className="font-semibold text-[#16132B]">
                    Want automatic comment sync? Switch to a free Business Account
                  </p>
                  <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-[#524E6E]">
                    <li>
                      In the TikTok app, open{" "}
                      <strong className="text-[#16132B]">
                        Settings and privacy → Account → Switch to Business Account
                      </strong>{" "}
                      (free).
                    </li>
                    <li>
                      In Selliboo <strong className="text-[#16132B]">Settings → Channels</strong>,
                      click <strong className="text-[#16132B]">Connect Business</strong> under
                      TikTok.
                    </li>
                    <li>
                      Selliboo syncs new comments automatically and unlocks 1-click DM &amp; comment
                      replies.
                    </li>
                  </ol>
                  {onOpenBusinessConnect && (
                    <button
                      type="button"
                      onClick={onOpenBusinessConnect}
                      className="mt-2.5 inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
                    >
                      <span>Connect TikTok Business instead</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              /* Creator Video Catalog Grid */
              <div className="space-y-3">
                {overview?.videosNotice && (
                  <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 text-xs text-[#28234A]">
                    {overview.videosNotice}
                  </div>
                )}

                {videos.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#C6C0DE] p-6 text-center text-xs text-[#524E6E]">
                    No videos loaded yet. If you haven&apos;t granted the{" "}
                    <code className="font-mono">video.list</code> permission, click{" "}
                    <strong>Switch account / Re-authorize scopes</strong> above.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {videos.map((vid) => {
                      const savedLeadCount = leadsByPostId.get(vid.id)?.length ?? 0;
                      const showCover =
                        vid.coverImageUrl &&
                        isSafeHttpOrLocalUrl(vid.coverImageUrl) &&
                        !brokenMediaUrls[vid.coverImageUrl];
                      return (
                        <div
                          key={vid.id}
                          className="flex gap-3 rounded-xl border border-[#E5E2F5] bg-white p-3"
                        >
                          {showCover ? (
                            <img
                              src={vid.coverImageUrl}
                              alt={vid.title || "TikTok video cover"}
                              referrerPolicy="no-referrer"
                              onError={() => markMediaBroken(vid.coverImageUrl!)}
                              className="h-24 w-16 shrink-0 rounded-lg border border-[#E5E2F5] object-cover"
                            />
                          ) : (
                            <div className="flex h-24 w-16 shrink-0 items-center justify-center rounded-lg bg-[#16132B] text-white">
                              <Film size={16} aria-hidden="true" />
                            </div>
                          )}
                          <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
                            <div>
                              <p className="line-clamp-2 text-xs font-semibold text-[#16132B]">
                                {vid.title || vid.videoDescription || "Untitled TikTok video"}
                              </p>
                              <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#524E6E] tabular-nums">
                                {vid.viewCount !== undefined && (
                                  <span>{formatCompactCount(vid.viewCount)} views</span>
                                )}
                                {vid.likeCount !== undefined && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatCompactCount(vid.likeCount)} likes</span>
                                  </>
                                )}
                                {vid.commentCount !== undefined && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatCompactCount(vid.commentCount)} comments</span>
                                  </>
                                )}
                                {vid.duration ? (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatDuration(vid.duration)}</span>
                                  </>
                                ) : null}
                              </div>
                              {savedLeadCount > 0 && (
                                <p className="mt-1 text-[11px] font-semibold text-[#4C26DC] tabular-nums">
                                  {savedLeadCount}{" "}
                                  {savedLeadCount === 1 ? "saved lead" : "saved leads"}
                                </p>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedVideo(vid);
                                  setCommentFeedback(null);
                                }}
                                className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#C6C0DE] bg-[#F7F6FC] px-2.5 text-[11px] font-semibold text-[#16132B] hover:border-[#6039F5] hover:bg-[#F2EEFE]"
                              >
                                <MessageSquare size={12} aria-hidden="true" />
                                <span>Comments &amp; Leads</span>
                              </button>

                              {vid.shareUrl && isSafeHttpOrLocalUrl(vid.shareUrl) && (
                                <a
                                  href={vid.shareUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex min-h-[36px] items-center gap-1 whitespace-nowrap text-[11px] font-semibold text-[#6039F5] hover:underline"
                                >
                                  <span>Watch</span>
                                  <ExternalLink size={11} aria-hidden="true" />
                                </a>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {overview?.videoHasMore && overview.videoCursor && (
                  <div className="flex justify-center pt-1">
                    <button
                      type="button"
                      disabled={loadingMore}
                      onClick={() => void loadOverview(overview.videoCursor)}
                      className="inline-flex min-h-[40px] items-center gap-2 whitespace-nowrap rounded-lg border border-[#C6C0DE] bg-white px-4 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                    >
                      {loadingMore && <Loader2 size={14} className="animate-spin" />}
                      <span>Load more videos</span>
                    </button>
                  </div>
                )}
              </div>
            )
          ) : (
            <form onSubmit={(e) => void handleSubmitVideo(e)} className="space-y-4">
              {overview?.creatorInfoNotice && (
                <div className="rounded-xl border border-[#F5D0A9] bg-[#FFFBEB] p-3 text-xs text-[#7A4A00]">
                  {overview.creatorInfoNotice}
                </div>
              )}

              {!canPublishDraft && !canPublishDirect && (
                <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs text-[#28234A]">
                  To publish or send drafts to TikTok, make sure{" "}
                  <code className="font-mono">video.upload</code> and/or{" "}
                  <code className="font-mono">video.publish</code> are enabled on your Login Kit
                  app, then click <strong>Switch account / Re-authorize scopes</strong>.
                </div>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setPublishMode("inbox_draft")}
                  className={`rounded-xl border p-3 text-left ${
                    publishMode === "inbox_draft"
                      ? "border-[#6039F5] bg-[#F7F6FC]"
                      : "border-[#E5E2F5] bg-white"
                  }`}
                >
                  <p className="text-xs font-semibold text-[#16132B]">Send to TikTok Drafts</p>
                  <p className="mt-0.5 text-[11px] text-[#524E6E]">
                    Uses <code className="font-mono">video.upload</code>. Opens in your TikTok Inbox
                    to edit &amp; add sound.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setPublishMode("direct")}
                  className={`rounded-xl border p-3 text-left ${
                    publishMode === "direct"
                      ? "border-[#6039F5] bg-[#F7F6FC]"
                      : "border-[#E5E2F5] bg-white"
                  }`}
                >
                  <p className="text-xs font-semibold text-[#16132B]">Direct Post to Profile</p>
                  <p className="mt-0.5 text-[11px] text-[#524E6E]">
                    Uses <code className="font-mono">video.publish</code>. Publishes directly with
                    your chosen privacy setting.
                  </p>
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#16132B]">
                  Public Video URL (HTTPS)
                </label>
                <input
                  type="url"
                  required
                  placeholder="https://your-verified-domain.com/video.mp4"
                  value={videoUrl}
                  onChange={(e) => setVideoUrl(e.target.value)}
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-[#7A7499] px-3 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-2 focus:ring-[#6039F5]/25"
                />
                <p className="mt-1 text-[11px] text-[#524E6E]">
                  TikTok pulls video files from a URL hosted on a domain verified in your TikTok
                  Developer Portal.
                </p>
              </div>

              {publishMode === "direct" && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-[#16132B]">
                      Caption / Title
                    </label>
                    <input
                      type="text"
                      maxLength={150}
                      placeholder="New arrivals in stock now! #selliboo"
                      value={videoTitle}
                      onChange={(e) => setVideoTitle(e.target.value)}
                      className="mt-1 min-h-[42px] w-full rounded-lg border border-[#7A7499] px-3 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-2 focus:ring-[#6039F5]/25"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#16132B]">
                      Who can view this video
                    </label>
                    <select
                      value={privacyLevel}
                      onChange={(e) =>
                        setPrivacyLevel(
                          e.target.value as
                            | "PUBLIC_TO_EVERYONE"
                            | "MUTUAL_FOLLOW_FRIENDS"
                            | "FOLLOWER_OF_CREATOR"
                            | "SELF_ONLY",
                        )
                      }
                      className="mt-1 min-h-[42px] w-full rounded-lg border border-[#7A7499] bg-white px-3 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-2 focus:ring-[#6039F5]/25"
                    >
                      {privacyOptions.map((opt) => (
                        <option key={opt} value={opt}>
                          {PRIVACY_LABELS[opt] ?? opt}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-wrap gap-4 text-xs text-[#28234A]">
                    <label className="inline-flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={disableComment}
                        disabled={overview?.creatorInfo?.commentDisabled}
                        onChange={(e) => setDisableComment(e.target.checked)}
                      />
                      <span>Disable comments</span>
                    </label>
                    <label className="inline-flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={disableDuet}
                        disabled={overview?.creatorInfo?.duetDisabled}
                        onChange={(e) => setDisableDuet(e.target.checked)}
                      />
                      <span>Disable Duet</span>
                    </label>
                    <label className="inline-flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={disableStitch}
                        disabled={overview?.creatorInfo?.stitchDisabled}
                        onChange={(e) => setDisableStitch(e.target.checked)}
                      />
                      <span>Disable Stitch</span>
                    </label>
                  </div>
                </>
              )}

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="submit"
                  disabled={publishing || !hasAccessToken}
                  className="inline-flex min-h-[42px] items-center gap-2 whitespace-nowrap rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                >
                  {publishing ? (
                    <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Send size={15} aria-hidden="true" />
                  )}
                  <span>
                    {publishing
                      ? "Submitting…"
                      : publishMode === "inbox_draft"
                        ? "Send to TikTok Drafts"
                        : "Publish to TikTok"}
                  </span>
                </button>

                {lastPublishId && (
                  <button
                    type="button"
                    disabled={checkingPublishStatus}
                    onClick={() => void handleCheckPublishStatus()}
                    className="inline-flex min-h-[42px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                  >
                    {checkingPublishStatus ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <RefreshCw size={14} />
                    )}
                    <span>Check publish status</span>
                  </button>
                )}
              </div>

              {lastPublishId && (
                <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs text-[#28234A]">
                  <p className="flex items-center gap-1.5 font-semibold text-[#16132B]">
                    <CheckCircle2 size={14} className="text-[#4C26DC]" />
                    <span>Submission ID:</span>
                    <code className="font-mono text-[11px]">{lastPublishId}</code>
                  </p>
                  {publishStatusResult && (
                    <p className="mt-1">
                      Status: <strong>{publishStatusResult.status || "PROCESSING"}</strong>
                      {publishStatusResult.failReason ? ` — ${publishStatusResult.failReason}` : ""}
                    </p>
                  )}
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
