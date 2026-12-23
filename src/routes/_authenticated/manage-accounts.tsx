import { type ChangeEvent, type DragEvent, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowLeft,
  AtSign,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  StickyNote,
  Trash2,
  UploadCloud,
  X,
  XCircle,
} from "lucide-react";
import { AppShell, useProfile } from "@/components/app-shell";
import { SchedulerPanel } from "@/components/scheduler-panel";
import { localInputToUtc } from "@/lib/scheduler";
import { ResilientImage } from "@/components/resilient-image";
import {
  compressSocialPhoto,
  compressSocialVideo,
  formatBytesLabel,
} from "@/lib/media-compression";
import {
  buildProductPostCaption,
  getSocialItemMediaUrls,
  type ConnectedSocialAccountSummary,
  type SocialContentCatalogOption,
  type SocialContentItem,
  type SocialContentMediaType,
  type SocialContentWorkspaceResponse,
  type SocialPublishPlatform,
  type TikTokPostOptions,
} from "@/lib/social-content";
import {
  createOrPublishSocialContent,
  deleteSocialContentItem,
  fetchSocialContentWorkspace,
  updateSocialContentItem,
  uploadSocialMedia,
} from "@/lib/storefront-sync";
import {
  cancelScheduledPostClient,
  createScheduledPostClient,
  fetchPageMentionsSearch,
  fetchScheduledPostsAndMentions,
  replyIncomingMentionClient,
} from "@/lib/meta-sync";
import { formatNaira, isSafeHttpOrLocalUrl } from "@/lib/storefront-types";

interface ManageAccountsSearch {
  create?: boolean | undefined;
}

export const Route = createFileRoute("/_authenticated/manage-accounts")({
  validateSearch: (search: Record<string, unknown>): ManageAccountsSearch => ({
    create:
      search["create"] === true ||
      search["create"] === "1" ||
      search["create"] === "true" ||
      undefined,
  }),
  head: () => ({
    meta: [
      { title: "Social Studio · selliboo" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      {
        name: "description",
        content:
          "Create drafts, promote catalog products, upload media, publish posts, and manage content across Facebook Page, Instagram Business, and TikTok Business.",
      },
      { property: "og:title", content: "Social Studio · selliboo" },
      {
        property: "og:description",
        content:
          "Create drafts, upload photos or videos, publish posts, and manage content across Facebook Page, Instagram Business, and TikTok Business.",
      },
    ],
  }),
  component: SocialStudioPage,
});

type StatusFilter = "all" | "published" | "draft" | "attention";
type PlatformFilter = "all" | SocialPublishPlatform;
const MAX_SOCIAL_PHOTOS = 10;

interface UploadedMediaStat {
  name: string;
  originalBytes: number;
  compressedBytes: number;
}

const PLATFORM_META: Record<
  SocialPublishPlatform,
  { label: string; shortLabel: string; labelText: string }
> = {
  facebook: {
    label: "Facebook Page",
    shortLabel: "Facebook",
    labelText: "text-[#1877F2]",
  },
  instagram: {
    label: "Instagram Business",
    shortLabel: "Instagram",
    labelText: "text-[#C13584]",
  },
  tiktok: {
    label: "TikTok Business",
    shortLabel: "TikTok",
    labelText: "text-[#16132B]",
  },
};

function OfficialChannelIcon({
  platform,
  size = 24,
}: {
  platform: SocialPublishPlatform;
  size?: number;
}) {
  if (platform === "facebook") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <circle cx="12" cy="12" r="12" fill="#1877F2" />
        <path
          d="M15.6 12.75l.47-3.06h-2.94V7.7c0-.84.41-1.66 1.73-1.66h1.34V3.43s-1.21-.21-2.37-.21c-2.42 0-4 1.47-4 4.12v2.35H7.15v3.06h2.68v7.4c.54.08 1.09.13 1.65.13s1.11-.05 1.65-.13v-7.4h2.47z"
          fill="#FFFFFF"
        />
      </svg>
    );
  }
  if (platform === "instagram") {
    const gradId = `ig_grad_${size}`;
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <defs>
          <linearGradient id={gradId} x1="2" y1="22" x2="22" y2="2" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F58529" />
            <stop offset="35%" stopColor="#DD2A7B" />
            <stop offset="70%" stopColor="#8134AF" />
            <stop offset="100%" stopColor="#515BD4" />
          </linearGradient>
        </defs>
        <rect x="0" y="0" width="24" height="24" rx="6" fill={`url(#${gradId})`} />
        <rect x="5.5" y="5.5" width="13" height="13" rx="3.8" stroke="#FFFFFF" strokeWidth="1.7" />
        <circle cx="12" cy="12" r="3.1" stroke="#FFFFFF" strokeWidth="1.7" />
        <circle cx="16.2" cy="7.8" r="0.95" fill="#FFFFFF" />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="0" y="0" width="24" height="24" rx="6" fill="#16132B" />
      <path
        d="M16.95 8.53a4.36 4.36 0 01-2.55-1.26 4.29 4.29 0 01-.99-1.91h-2.3v8.87a1.93 1.93 0 01-1.93 1.92 1.93 1.93 0 01-1.93-1.92 1.93 1.93 0 011.93-1.92c.21 0 .41.03.6.09V10a4.28 4.28 0 00-.6-.04 4.24 4.24 0 00-4.24 4.24 4.24 4.24 0 004.24 4.24 4.24 4.24 0 004.24-4.24V9.8a6.56 6.56 0 003.53 1.03V8.53z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

function StatusText({ status }: { status: SocialContentItem["status"] }) {
  if (status === "published") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#065F46] whitespace-nowrap">
        <CheckCircle2 size={12} aria-hidden="true" />
        <span>Published</span>
      </span>
    );
  }
  if (status === "partial") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#8A5300] whitespace-nowrap">
        <AlertTriangle size={12} aria-hidden="true" />
        <span>Partial</span>
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#B42318] whitespace-nowrap">
        <XCircle size={12} aria-hidden="true" />
        <span>Failed</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#4C26DC] whitespace-nowrap">
      <FileText size={12} aria-hidden="true" />
      <span>Draft</span>
    </span>
  );
}

function formatDateTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function MediaFallbackBox({ type, label }: { type: "image" | "video"; label: string }) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center bg-[#F7F6FC] px-2 text-center text-[#524E6E]">
      {type === "video" ? (
        <Film size={16} className="text-[#4C26DC]" aria-hidden="true" />
      ) : (
        <ImageIcon size={16} className="text-[#7B7699]" aria-hidden="true" />
      )}
      <span className="mt-1 max-w-full truncate text-[10px] font-medium">{label}</span>
    </div>
  );
}

function SocialStudioPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const search = Route.useSearch();
  const isCreatePage = Boolean(search.create);
  const { data: profile } = useProfile();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const editFileInputRef = useRef<HTMLInputElement | null>(null);
  const autoSyncAttemptedRef = useRef(false);

  const {
    data: workspace,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ["socialContentWorkspace"],
    queryFn: async () => {
      const res = await fetchSocialContentWorkspace(false);
      if (!res) throw new Error("Could not load connected social media accounts.");
      return res;
    },
  });

  // Channel target selection (top-right icon bar on Create Post page)
  const [selectedTargets, setSelectedTargets] = useState<SocialPublishPlatform[]>([]);
  const [targetsInitialized, setTargetsInitialized] = useState(false);

  // Facebook-style Create post state
  const [caption, setCaption] = useState("");
  const [mediaType, setMediaType] = useState<SocialContentMediaType>("text");
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);
  const [uploadedFileName, setUploadedFileName] = useState("");
  const [mediaUploadStats, setMediaUploadStats] = useState<UploadedMediaStat[]>([]);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(
    null,
  );
  const uploadingMedia = uploadProgress !== null;
  const [dragActive, setDragActive] = useState(false);
  const [showMediaTray, setShowMediaTray] = useState(false);
  const [showProductPicker, setShowProductPicker] = useState(false);
  const [showNoteField, setShowNoteField] = useState(false);
  const [showTikTokTray, setShowTikTokTray] = useState(false);
  const [linkedProductId, setLinkedProductId] = useState("");
  const [note, setNote] = useState("");
  const [tiktokOptions, setTiktokOptions] = useState<TikTokPostOptions>({
    disableComment: false,
    disableDuet: false,
    disableStitch: false,
  });
  const [composerBusy, setComposerBusy] = useState<"draft" | "publish" | "schedule" | null>(null);

  // M03: Page @Mentions & Scheduled Publishing state
  const [showMentionTray, setShowMentionTray] = useState(false);
  const [mentionQuery, setMentionQuery] = useState("");
  const [mentionSearching, setMentionSearching] = useState(false);
  const [mentionSuggestions, setMentionSuggestions] = useState<
    Array<{ id: string; name: string; category?: string }>
  >([]);
  const [pageMentionsApprovedFlag, setPageMentionsApprovedFlag] = useState<boolean | null>(null);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleTimezone, setScheduleTimezone] = useState("Africa/Lagos");
  const [scheduledFor, setScheduledFor] = useState(() => {
    const dt = new Date(Date.now() + 60 * 60_000);
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Africa/Lagos",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .format(dt)
      .replace(" ", "T");
  });
  const [studioMetaTab, setStudioMetaTab] = useState<"none" | "scheduled" | "mentions">("none");
  const [runningDuePosts, setRunningDuePosts] = useState(false);
  const [cancelingPostId, setCancelingPostId] = useState<string | null>(null);
  const [mentionReplyText, setMentionReplyText] = useState<Record<string, string>>({});
  const [replyingMentionId, setReplyingMentionId] = useState<string | null>(null);

  const { data: scheduledAndMentions, refetch: refetchScheduledAndMentions } = useQuery({
    queryKey: ["metaScheduledAndMentions"],
    queryFn: async () => {
      const res = await fetchScheduledPostsAndMentions();
      return res.ok ? (res.data ?? null) : null;
    },
  });

  // Library sync & filter state
  const [syncingLive, setSyncingLive] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [toast, setToast] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [permissionAlert, setPermissionAlert] = useState<{
    channel: "facebook" | "instagram";
    text: string;
    missingPermissions?: string[] | undefined;
  } | null>(null);

  // Edit modal state
  const [editingItem, setEditingItem] = useState<SocialContentItem | null>(null);
  const [editCaption, setEditCaption] = useState("");
  const [editMediaType, setEditMediaType] = useState<SocialContentMediaType>("text");
  const [editMediaUrls, setEditMediaUrls] = useState<string[]>([]);
  const [editMediaStats, setEditMediaStats] = useState<UploadedMediaStat[]>([]);
  const [editUploadProgress, setEditUploadProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const editUploadingMedia = editUploadProgress !== null;
  const [editTargets, setEditTargets] = useState<SocialPublishPlatform[]>([]);
  const [editProductId, setEditProductId] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editTiktokOptions, setEditTiktokOptions] = useState<TikTokPostOptions>({
    disableComment: false,
    disableDuet: false,
    disableStitch: false,
  });
  const [savingEdit, setSavingEdit] = useState<"save" | "publish" | null>(null);

  // Delete modal state
  const [deletingItem, setDeletingItem] = useState<SocialContentItem | null>(null);
  const [deleteRemoteAlso, setDeleteRemoteAlso] = useState(false);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const accounts = useMemo<ConnectedSocialAccountSummary[]>(
    () => workspace?.accounts ?? [],
    [workspace?.accounts],
  );
  const items = useMemo<SocialContentItem[]>(() => workspace?.items ?? [], [workspace?.items]);
  const catalogProducts = useMemo<SocialContentCatalogOption[]>(
    () => workspace?.catalogProducts ?? [],
    [workspace?.catalogProducts],
  );

  useEffect(() => {
    if (!workspace || targetsInitialized) return;
    const ready = workspace.accounts.filter((a) => a.canPublishLive).map((a) => a.platform);
    if (ready.length > 0) {
      setSelectedTargets(ready);
    } else {
      const connected = workspace.accounts.filter((a) => a.connected).map((a) => a.platform);
      setSelectedTargets(connected.length > 0 ? connected : ["facebook"]);
    }
    setTargetsInitialized(true);
  }, [workspace, targetsInitialized]);

  useEffect(() => {
    if (!workspace || isCreatePage || autoSyncAttemptedRef.current) return;
    const hasSyncable = workspace.accounts.some((a) => a.canSyncPosts);
    if (!hasSyncable) return;
    const lastSyncMs = workspace.lastSyncedAt ? new Date(workspace.lastSyncedAt).getTime() : 0;
    const isStale = !lastSyncMs || Number.isNaN(lastSyncMs) || Date.now() - lastSyncMs > 2 * 60_000;
    if (!isStale) return;

    autoSyncAttemptedRef.current = true;
    let active = true;
    setSyncingLive(true);
    void fetchSocialContentWorkspace(true)
      .then((synced) => {
        if (active && synced) {
          qc.setQueryData(["socialContentWorkspace"], synced);
        }
      })
      .catch(() => {
        // Non-fatal background sync error
      })
      .finally(() => {
        setSyncingLive(false);
      });
    return () => {
      active = false;
    };
  }, [workspace, isCreatePage, qc]);

  useEffect(() => {
    if (!editingItem && !deletingItem) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (deletingItem && !deletingBusy) setDeletingItem(null);
        else if (editingItem && !savingEdit) setEditingItem(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deletingBusy, deletingItem, editingItem, savingEdit]);

  function openCreatePage() {
    setToast(null);
    void navigate({ to: "/manage-accounts", search: { create: true } });
  }

  function closeCreatePage() {
    void navigate({ to: "/manage-accounts", search: {} });
  }

  function applyWorkspaceUpdate(next?: SocialContentWorkspaceResponse) {
    if (next) {
      qc.setQueryData(["socialContentWorkspace"], next);
    } else {
      void qc.invalidateQueries({ queryKey: ["socialContentWorkspace"] });
    }
  }

  function toggleTarget(platform: SocialPublishPlatform) {
    setSelectedTargets((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform],
    );
  }

  function handleSelectCatalogProduct(productId: string) {
    setLinkedProductId(productId);
    if (!productId || !workspace) return;
    const product = catalogProducts.find((p) => p.id === productId);
    if (!product) return;

    setCaption(
      buildProductPostCaption({
        product,
        storefrontSlug: workspace.storefrontSlug,
        businessName: workspace.businessName,
      }),
    );

    if (product.videoUrl && isSafeHttpOrLocalUrl(product.videoUrl)) {
      setMediaType("video");
      setMediaUrls([product.videoUrl]);
      setMediaUploadStats([]);
      setUploadedFileName(`${product.name} (video)`);
      setShowMediaTray(true);
    } else if (product.imageUrl && isSafeHttpOrLocalUrl(product.imageUrl)) {
      setMediaType("image");
      setMediaUrls([product.imageUrl]);
      setMediaUploadStats([]);
      setUploadedFileName(`${product.name} (photo)`);
      setShowMediaTray(true);
    }
  }

  function clearAttachedMedia() {
    setMediaType("text");
    setMediaUrls([]);
    setMediaUploadStats([]);
    setUploadedFileName("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function removeMediaAt(index: number, target: "composer" | "edit") {
    if (target === "composer") {
      setMediaUrls((prev) => {
        const next = prev.filter((_, i) => i !== index);
        if (next.length === 0) {
          setMediaType("text");
          setUploadedFileName("");
        }
        return next;
      });
      setMediaUploadStats((prev) => prev.filter((_, i) => i !== index));
    } else {
      setEditMediaUrls((prev) => {
        const next = prev.filter((_, i) => i !== index);
        if (next.length === 0) setEditMediaType("text");
        return next;
      });
      setEditMediaStats((prev) => prev.filter((_, i) => i !== index));
    }
  }

  function resetComposer() {
    setCaption("");
    clearAttachedMedia();
    setShowMediaTray(false);
    setShowProductPicker(false);
    setShowNoteField(false);
    setShowTikTokTray(false);
    setLinkedProductId("");
    setNote("");
  }

  async function processUploadedFiles(files: File[], target: "composer" | "edit") {
    if (files.length === 0) return;
    const validImages = files.filter((f) => f.type.startsWith("image/"));
    const validVideos = files.filter((f) => f.type.startsWith("video/"));

    if (validImages.length === 0 && validVideos.length === 0) {
      setToast({
        kind: "error",
        text: "Unsupported file type. Upload JPG, PNG, WebP, GIF images or an MP4/WebM/MOV video.",
      });
      return;
    }

    const setProgress = target === "composer" ? setUploadProgress : setEditUploadProgress;

    if (validVideos.length > 0 && validImages.length === 0) {
      const videoFile = validVideos[0]!;
      setProgress({ current: 1, total: 1 });
      try {
        const compressed = await compressSocialVideo(videoFile);
        const uploaded = await uploadSocialMedia({
          kind: "video",
          mimeType: compressed.mimeType,
          base64Data: compressed.base64Data,
          label: videoFile.name.slice(0, 80),
        });
        if (uploaded.error || !uploaded.url) {
          setToast({ kind: "error", text: uploaded.error || "Could not upload video." });
          return;
        }
        const stat: UploadedMediaStat = {
          name: videoFile.name,
          originalBytes: compressed.originalBytes,
          compressedBytes: compressed.compressedBytes,
        };
        if (target === "composer") {
          setMediaType("video");
          setMediaUrls([uploaded.url]);
          setMediaUploadStats([stat]);
          setUploadedFileName(videoFile.name);
          setShowMediaTray(true);
        } else {
          setEditMediaType("video");
          setEditMediaUrls([uploaded.url]);
          setEditMediaStats([stat]);
        }
        setToast(null);
      } catch (err) {
        setToast({
          kind: "error",
          text: err instanceof Error ? err.message : "Could not process selected video.",
        });
      } finally {
        setProgress(null);
      }
      return;
    }

    const existingImages =
      target === "composer"
        ? mediaType === "image"
          ? mediaUrls
          : []
        : editMediaType === "image"
          ? editMediaUrls
          : [];
    const remainingSlots = MAX_SOCIAL_PHOTOS - existingImages.length;

    if (remainingSlots <= 0) {
      setToast({
        kind: "error",
        text: `Maximum ${MAX_SOCIAL_PHOTOS} photos allowed per post. Remove a photo to add another.`,
      });
      return;
    }

    const batch = validImages.slice(0, remainingSlots);
    const skippedExcess = validImages.length - batch.length;
    const newUrls: string[] = [];
    const newStats: UploadedMediaStat[] = [];

    try {
      for (let i = 0; i < batch.length; i++) {
        const file = batch[i]!;
        setProgress({ current: i + 1, total: batch.length });
        const compressed = await compressSocialPhoto(file);
        const uploaded = await uploadSocialMedia({
          kind: "image",
          mimeType: compressed.mimeType,
          base64Data: compressed.base64Data,
          label: file.name.slice(0, 80),
        });
        if (uploaded.error || !uploaded.url) {
          setToast({
            kind: "error",
            text: uploaded.error || `Could not upload ${file.name}.`,
          });
          return;
        }
        newUrls.push(uploaded.url);
        newStats.push({
          name: file.name,
          originalBytes: compressed.originalBytes,
          compressedBytes: compressed.compressedBytes,
        });
      }

      if (target === "composer") {
        const baseStats = mediaType === "image" ? mediaUploadStats : [];
        setMediaType("image");
        setMediaUrls([...existingImages, ...newUrls]);
        setMediaUploadStats([...baseStats, ...newStats]);
        setUploadedFileName(batch[batch.length - 1]?.name ?? "Uploaded photos");
        setShowMediaTray(true);
      } else {
        const baseStats = editMediaType === "image" ? editMediaStats : [];
        setEditMediaType("image");
        setEditMediaUrls([...existingImages, ...newUrls]);
        setEditMediaStats([...baseStats, ...newStats]);
      }

      if (skippedExcess > 0 || validVideos.length > 0) {
        setToast({
          kind: "info",
          text:
            skippedExcess > 0
              ? `Added ${batch.length} photos (maximum ${MAX_SOCIAL_PHOTOS} photos per post).`
              : "Added selected photos. Posts support multiple photos or a single video.",
        });
      } else {
        setToast(null);
      }
    } catch (err) {
      setToast({
        kind: "error",
        text: err instanceof Error ? err.message : "Could not process selected images.",
      });
    } finally {
      setProgress(null);
    }
  }

  function handleFileInputChange(e: ChangeEvent<HTMLInputElement>, target: "composer" | "edit") {
    const files = Array.from(e.target.files ?? []);
    if (files.length > 0) void processUploadedFiles(files, target);
    e.target.value = "";
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) void processUploadedFiles(files, "composer");
  }

  async function handleSyncLivePosts() {
    setSyncingLive(true);
    try {
      const synced = await fetchSocialContentWorkspace(true);
      if (!synced) {
        setToast({ kind: "error", text: "Could not sync live posts from your social channels." });
        return;
      }
      applyWorkspaceUpdate(synced);
      const noticeCount = Object.keys(synced.syncNotices ?? {}).length;
      setToast({
        kind: "info",
        text:
          noticeCount > 0
            ? "Synced available live posts. Check channel notices below for details."
            : "Live posts and engagement figures refreshed across connected channels.",
      });
    } finally {
      setSyncingLive(false);
    }
  }

  async function handleSearchPageMentions(q: string) {
    setMentionQuery(q);
    setMentionSearching(true);
    try {
      const res = await fetchPageMentionsSearch(q.trim());
      if (res.ok && res.data) {
        setMentionSuggestions(res.data.pageSuggestions);
        setPageMentionsApprovedFlag(res.data.pageMentionsApproved);
      } else if (res.error) {
        setToast({ kind: "error", text: res.error });
      }
    } finally {
      setMentionSearching(false);
    }
  }

  function insertPageMentionToken(pageId: string, pageName: string) {
    const token = `@[${pageId}]`;
    setCaption((prev) => {
      const trimmed = prev.trimEnd();
      return trimmed ? `${trimmed} ${token} ` : `${token} `;
    });
    setToast({ kind: "info", text: `Inserted verified Page mention ${token} (${pageName}).` });
  }

  async function handleSchedulePostSubmit() {
    if (selectedTargets.length === 0) {
      setToast({
        kind: "error",
        text: "Select at least one social channel icon at the top right first.",
      });
      return;
    }
    if (!caption.trim() && mediaUrls.length === 0) {
      setToast({
        kind: "error",
        text: "Write a caption or upload photos/video first.",
      });
      return;
    }
    if (!scheduledFor || Number.isNaN(new Date(scheduledFor).getTime())) {
      setToast({ kind: "error", text: "Choose a valid future date and time to schedule." });
      return;
    }
    setComposerBusy("schedule");
    try {
      let isoTarget: string;
      try {
        isoTarget = localInputToUtc(scheduledFor, scheduleTimezone);
      } catch (err) {
        setToast({
          kind: "error",
          text: err instanceof Error ? err.message : "Choose a valid future date and time.",
        });
        return;
      }
      const res = await createScheduledPostClient({
        caption: caption.trim(),
        mediaType,
        ...(mediaUrls[0] ? { mediaUrl: mediaUrls[0] } : {}),
        ...(mediaUrls.length > 0 ? { mediaUrls } : {}),
        targets: selectedTargets,
        scheduledFor: isoTarget,
        timezone: scheduleTimezone,
        ...(selectedTargets.includes("tiktok") ? { tiktokOptions } : {}),
      });
      if (!res.ok) {
        setToast({
          kind: "error",
          text: res.structuredError?.remediation || res.error || "Could not schedule post.",
        });
        return;
      }
      const count = res.data?.scheduledCount ?? selectedTargets.length;
      await refetchScheduledAndMentions();
      resetComposer();
      setScheduleEnabled(false);
      closeCreatePage();
      setStudioMetaTab("scheduled");
      setToast({
        kind: "info",
        text: `Scheduled post across ${count} channel${count === 1 ? "" : "s"} for ${formatDateTime(isoTarget)} (${scheduleTimezone}).`,
      });
    } finally {
      setComposerBusy(null);
    }
  }

  async function handleRunDueScheduledPosts() {
    setRunningDuePosts(true);
    try {
      await Promise.all([refetchScheduledAndMentions(), refetch()]);
      setToast({
        kind: "info",
        text: "Scheduled execution status refreshed.",
      });
    } finally {
      setRunningDuePosts(false);
    }
  }

  async function handleCancelScheduledPost(id: string) {
    setCancelingPostId(id);
    try {
      const res = await cancelScheduledPostClient(id);
      if (!res.ok) {
        setToast({ kind: "error", text: res.error || "Could not cancel scheduled post." });
        return;
      }
      await refetchScheduledAndMentions();
      setToast({ kind: "info", text: "Scheduled post canceled." });
    } finally {
      setCancelingPostId(null);
    }
  }

  async function handleReplyIncomingMention(mentionId: string) {
    const msg = (mentionReplyText[mentionId] || "").trim();
    if (!msg) return;
    setReplyingMentionId(mentionId);
    try {
      const res = await replyIncomingMentionClient(mentionId, msg);
      if (!res.ok) {
        setToast({
          kind: "error",
          text: res.structuredError?.remediation || res.error || "Could not reply to mention.",
        });
        return;
      }
      setMentionReplyText((prev) => ({ ...prev, [mentionId]: "" }));
      await refetchScheduledAndMentions();
      setToast({
        kind: "info",
        text: res.data?.delivered
          ? "Mention reply sent to Facebook Page comment."
          : "Mention reply logged (live Page token/feature approval pending).",
      });
    } finally {
      setReplyingMentionId(null);
    }
  }

  async function handleCreateSubmit(action: "save_draft" | "publish") {
    if (selectedTargets.length === 0) {
      setToast({
        kind: "error",
        text: "Select at least one social channel icon at the top right first.",
      });
      return;
    }
    if (!caption.trim() && mediaUrls.length === 0) {
      setToast({
        kind: "error",
        text: "Write a caption or upload photos/video first.",
      });
      return;
    }

    setComposerBusy(action === "save_draft" ? "draft" : "publish");
    setPermissionAlert(null);
    try {
      const res = await createOrPublishSocialContent({
        action,
        caption: caption.trim(),
        mediaType,
        ...(mediaUrls[0] ? { mediaUrl: mediaUrls[0] } : {}),
        ...(mediaUrls.length > 0 ? { mediaUrls } : {}),
        targets: selectedTargets,
        ...(linkedProductId ? { linkedProductId } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(selectedTargets.includes("tiktok") ? { tiktokOptions } : {}),
      });

      if (res.error || !res.item) {
        if (res.item) {
          applyWorkspaceUpdate(res.workspace);
        }
        if (res.reconnectUrl || (res.missingPermissions && res.missingPermissions.length > 0)) {
          setPermissionAlert({
            channel: selectedTargets.includes("facebook") ? "facebook" : "instagram",
            text: res.error || "Missing channel permissions for publishing.",
            missingPermissions: res.missingPermissions,
          });
        }
        setToast({ kind: "error", text: res.error || "Could not save or publish content." });
        return;
      }

      applyWorkspaceUpdate(res.workspace);

      if (action === "save_draft") {
        resetComposer();
        closeCreatePage();
        setToast({ kind: "info", text: "Draft saved to Social Studio." });
        return;
      }

      if (res.item.status === "published") {
        resetComposer();
        closeCreatePage();
        setToast({
          kind: "info",
          text: `Published to ${res.item.targets.map((t) => PLATFORM_META[t].shortLabel).join(", ")}.`,
        });
      } else if (res.item.status === "partial") {
        const fbRes = res.item.channelResults["facebook"];
        const igRes = res.item.channelResults["instagram"];
        const permIssue = fbRes?.reconnectUrl
          ? {
              channel: "facebook" as const,
              text: fbRes.error || "Facebook publishing needs reauthorization.",
              missingPermissions: fbRes.missingPermissions,
            }
          : igRes?.reconnectUrl
            ? {
                channel: "instagram" as const,
                text: igRes.error || "Instagram publishing needs reauthorization.",
                missingPermissions: igRes.missingPermissions,
              }
            : null;
        if (permIssue) setPermissionAlert(permIssue);
        resetComposer();
        closeCreatePage();
        setToast({
          kind: "info",
          text: "Published to ready channels; check the post row for targets needing attention.",
        });
      } else {
        const fbRes = res.item.channelResults["facebook"];
        const igRes = res.item.channelResults["instagram"];
        const permIssue = fbRes?.reconnectUrl
          ? {
              channel: "facebook" as const,
              text: fbRes.error || "Facebook publishing needs reauthorization.",
              missingPermissions: fbRes.missingPermissions,
            }
          : igRes?.reconnectUrl
            ? {
                channel: "instagram" as const,
                text: igRes.error || "Instagram publishing needs reauthorization.",
                missingPermissions: igRes.missingPermissions,
              }
            : null;
        if (permIssue) setPermissionAlert(permIssue);
        resetComposer();
        closeCreatePage();
        setToast({
          kind: "error",
          text: "Saved to library, but live publishing failed. Check the error note on the post.",
        });
      }
    } catch (err) {
      setToast({
        kind: "error",
        text: err instanceof Error ? err.message : "Could not reach server to save or publish.",
      });
    } finally {
      setComposerBusy(null);
    }
  }

  function openEditModal(item: SocialContentItem) {
    setEditingItem(item);
    setEditCaption(item.caption);
    setEditMediaType(item.mediaType);
    setEditMediaUrls(getSocialItemMediaUrls(item));
    setEditMediaStats([]);
    setEditTargets(item.targets);
    setEditProductId(item.linkedProductId ?? "");
    setEditNote(item.note ?? "");
    setEditTiktokOptions(
      item.tiktokOptions ?? {
        disableComment: false,
        disableDuet: false,
        disableStitch: false,
      },
    );
  }

  function toggleEditTarget(platform: SocialPublishPlatform) {
    setEditTargets((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform],
    );
  }

  async function handleSaveEdit(publishNow: boolean) {
    if (!editingItem) return;
    if (editTargets.length === 0) {
      setToast({ kind: "error", text: "Keep at least one target channel selected." });
      return;
    }

    setSavingEdit(publishNow ? "publish" : "save");
    try {
      const res = await updateSocialContentItem(editingItem.id, {
        caption: editCaption.trim(),
        mediaType: editMediaType,
        mediaUrl: editMediaUrls[0] ?? "",
        mediaUrls: editMediaUrls,
        targets: editTargets,
        linkedProductId: editProductId || null,
        note: editNote.trim() || null,
        publishNow,
        ...(editTargets.includes("tiktok") ? { tiktokOptions: editTiktokOptions } : {}),
      });
      if (res.error) {
        if (res.reconnectUrl || (res.missingPermissions && res.missingPermissions.length > 0)) {
          setPermissionAlert({
            channel: editTargets.includes("facebook") ? "facebook" : "instagram",
            text: res.error,
            missingPermissions: res.missingPermissions,
          });
        }
        setToast({ kind: "error", text: res.error });
        return;
      }
      applyWorkspaceUpdate(res.workspace);
      setEditingItem(null);
      if (res.item?.status === "failed") {
        setToast({
          kind: "error",
          text:
            res.notices && res.notices.length > 0
              ? res.notices.join(" · ")
              : "Live publishing failed. Check the error note on the post.",
        });
      } else {
        setToast({
          kind: "info",
          text:
            res.notices && res.notices.length > 0
              ? res.notices.join(" ")
              : publishNow
                ? "Post updated and published."
                : "Post updated.",
        });
      }
    } catch (err) {
      setToast({
        kind: "error",
        text: err instanceof Error ? err.message : "Could not update post.",
      });
    } finally {
      setSavingEdit(null);
    }
  }

  function openDeleteModal(item: SocialContentItem) {
    setDeletingItem(item);
    const hasFbRemote = Boolean(item.channelResults["facebook"]?.remotePostId);
    setDeleteRemoteAlso(hasFbRemote);
  }

  async function handleConfirmDelete() {
    if (!deletingItem) return;
    setDeletingBusy(true);
    try {
      const res = await deleteSocialContentItem(deletingItem.id, deleteRemoteAlso);
      if (res.error) {
        if (res.reconnectUrl || (res.missingPermissions && res.missingPermissions.length > 0)) {
          setPermissionAlert({
            channel: "facebook",
            text: res.error,
            missingPermissions: res.missingPermissions,
          });
        }
        setToast({ kind: "error", text: res.error });
        return;
      }
      applyWorkspaceUpdate(res.workspace);
      setDeletingItem(null);
      setToast({
        kind: "info",
        text:
          res.notices && res.notices.length > 0
            ? res.notices.join(" ")
            : "Post removed from Social Studio.",
      });
    } finally {
      setDeletingBusy(false);
    }
  }

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter === "published" && item.status !== "published") return false;
      if (statusFilter === "draft" && item.status !== "draft") return false;
      if (statusFilter === "attention" && item.status !== "partial" && item.status !== "failed") {
        return false;
      }
      if (platformFilter !== "all" && !item.targets.includes(platformFilter)) return false;
      if (q) {
        const haystack =
          `${item.caption} ${item.linkedProductName ?? ""} ${item.note ?? ""}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [items, platformFilter, searchQuery, statusFilter]);

  const stats = useMemo(() => {
    let publishedCount = 0;
    let draftCount = 0;
    let attentionCount = 0;
    for (const item of items) {
      if (item.status === "published") publishedCount++;
      else if (item.status === "draft") draftCount++;
      else attentionCount++;
    }
    return { publishedCount, draftCount, attentionCount };
  }, [items]);

  const composerNeedsMediaWarning = useMemo(() => {
    const warnings: string[] = [];
    if (selectedTargets.includes("instagram") && mediaUrls.length === 0) {
      warnings.push("Instagram requires at least one uploaded photo or video to publish live");
    }
    if (selectedTargets.includes("tiktok") && mediaUrls.length === 0) {
      warnings.push("TikTok Business requires an uploaded video or photo to publish live");
    }
    return warnings;
  }, [mediaUrls.length, selectedTargets]);

  const composerCompressionTotals = useMemo(() => {
    if (mediaUploadStats.length === 0) return null;
    const orig = mediaUploadStats.reduce((sum, s) => sum + s.originalBytes, 0);
    const comp = mediaUploadStats.reduce((sum, s) => sum + s.compressedBytes, 0);
    if (orig <= 0 || comp <= 0) return null;
    return {
      originalLabel: formatBytesLabel(orig),
      compressedLabel: formatBytesLabel(comp),
    };
  }, [mediaUploadStats]);

  const editCompressionTotals = useMemo(() => {
    if (editMediaStats.length === 0) return null;
    const orig = editMediaStats.reduce((sum, s) => sum + s.originalBytes, 0);
    const comp = editMediaStats.reduce((sum, s) => sum + s.compressedBytes, 0);
    if (orig <= 0 || comp <= 0) return null;
    return {
      originalLabel: formatBytesLabel(orig),
      compressedLabel: formatBytesLabel(comp),
    };
  }, [editMediaStats]);

  const businessDisplayName =
    profile?.business_name?.trim() || workspace?.businessName || "Your Business";
  const businessInitial = businessDisplayName.charAt(0).toUpperCase() || "S";

  const selectedProductOption = useMemo(
    () => catalogProducts.find((p) => p.id === linkedProductId),
    [catalogProducts, linkedProductId],
  );

  const hasActiveFilters =
    statusFilter !== "all" || platformFilter !== "all" || searchQuery.trim().length > 0;

  const editingFacebookLive = Boolean(editingItem?.channelResults["facebook"]?.remotePostId);
  const editingIgOrTikTokLive = Boolean(
    editingItem?.channelResults["instagram"]?.remotePostId ||
    editingItem?.channelResults["tiktok"]?.remotePostId,
  );
  const deletingFacebookRemote = Boolean(deletingItem?.channelResults["facebook"]?.remotePostId);
  const deletingIgOrTikTokRemote = Boolean(
    deletingItem?.channelResults["instagram"]?.remotePostId ||
    deletingItem?.channelResults["tiktok"]?.remotePostId,
  );

  // =========================================================================
  // Full-Page "Create post" Workspace (Facebook-style composer + Top-Right icons)
  // =========================================================================
  if (isCreatePage) {
    return (
      <AppShell
        title="Create post"
        intro="Write your update, upload a photo or video, and publish to your selected channels."
        headerAction={
          <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
            <span className="text-xs font-medium text-[#524E6E] sm:hidden">Post to:</span>
            <div
              role="group"
              aria-label="Select social channels"
              className="flex items-center gap-2"
            >
              {(["facebook", "instagram", "tiktok"] as const).map((platform) => {
                const meta = PLATFORM_META[platform];
                const acct = accounts.find((a) => a.platform === platform);
                const selected = selectedTargets.includes(platform);
                const statusSummary = acct?.canPublishLive
                  ? `${acct.accountName} (Ready)`
                  : acct?.connected
                    ? `${acct.accountName} (Needs OAuth)`
                    : "Not connected (Draft only)";

                return (
                  <button
                    key={platform}
                    type="button"
                    onClick={() => toggleTarget(platform)}
                    aria-pressed={selected}
                    aria-label={`${meta.label} — ${statusSummary}`}
                    title={`${meta.label}: ${statusSummary}`}
                    className={`relative flex h-9 w-9 items-center justify-center rounded-lg border transition-all ${
                      selected
                        ? "border-[#6039F5] bg-[#FAF9FE] shadow-xs"
                        : "border-[#E5E2F5] bg-white opacity-45 hover:opacity-80"
                    }`}
                  >
                    <OfficialChannelIcon platform={platform} size={22} />
                    {selected && (
                      <span
                        aria-hidden="true"
                        className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border-2 border-white bg-[#6039F5] text-white"
                      >
                        <Check size={9} strokeWidth={3} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        }
      >
        {/* Top Back Navigation */}
        <div className="mb-3 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={closeCreatePage}
            className="inline-flex min-h-[34px] items-center gap-1.5 text-xs font-semibold text-[#524E6E] hover:text-[#16132B] whitespace-nowrap"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>Back to Social Studio</span>
          </button>

          <Link
            to="/settings"
            search={{ tab: "channels" }}
            className="text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
          >
            Manage connected accounts
          </Link>
        </div>

        {toast && (
          <div
            role={toast.kind === "error" ? "alert" : "status"}
            aria-live="polite"
            className={`mb-4 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs font-medium sm:text-sm ${
              toast.kind === "error"
                ? "border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]"
                : "border-[#D9D3F5] bg-white text-[#16132B]"
            }`}
          >
            <div className="flex min-w-0 items-center gap-2">
              {toast.kind === "error" ? (
                <AlertTriangle size={15} className="shrink-0 text-[#B42318]" aria-hidden="true" />
              ) : (
                <CheckCircle2 size={15} className="shrink-0 text-[#6039F5]" aria-hidden="true" />
              )}
              <span className="break-words">{toast.text}</span>
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setToast(null)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#524E6E] hover:bg-[#F7F6FC]"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {(permissionAlert ||
          accounts.some(
            (a) =>
              selectedTargets.includes(a.platform) &&
              a.connected &&
              ((a.missingPermissions && a.missingPermissions.length > 0) ||
                (a.missingTasks && a.missingTasks.length > 0) ||
                a.tokenStatus === "expired" ||
                a.tokenStatus === "revoked"),
          )) && (
          <div
            role="alert"
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#991B1B]"
          >
            <div className="min-w-0 flex-1 space-y-1">
              {permissionAlert && <p className="font-semibold">{permissionAlert.text}</p>}
              {accounts
                .filter(
                  (a) =>
                    selectedTargets.includes(a.platform) &&
                    a.connected &&
                    ((a.missingPermissions && a.missingPermissions.length > 0) ||
                      (a.missingTasks && a.missingTasks.length > 0) ||
                      a.tokenStatus === "expired" ||
                      a.tokenStatus === "revoked"),
                )
                .map((acct) => (
                  <p key={acct.platform}>
                    <strong>{PLATFORM_META[acct.platform].label}:</strong>{" "}
                    {acct.tokenStatus === "expired" || acct.tokenStatus === "revoked"
                      ? `Token ${acct.tokenStatus}.`
                      : acct.missingPermissions && acct.missingPermissions.length > 0
                        ? `Missing permission(s): ${acct.missingPermissions.join(", ")}.`
                        : `Missing Page task(s): ${(acct.missingTasks ?? []).join(", ")}.`}
                  </p>
                ))}
            </div>
            <Link
              to="/settings"
              search={{
                tab: "channels",
                permissions:
                  permissionAlert?.channel ??
                  (selectedTargets.includes("facebook") ? "facebook" : "instagram"),
                reconnect:
                  permissionAlert?.channel ??
                  (selectedTargets.includes("facebook") ? "facebook" : "instagram"),
              }}
              className="btn btn-sm shrink-0 border border-[#FECACA] bg-white font-semibold text-[#B42318] whitespace-nowrap"
            >
              Fix permissions in Settings
            </Link>
          </div>
        )}

        {/* Hidden File Input for direct multi-photo/video upload */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
          onChange={(e) => handleFileInputChange(e, "composer")}
          className="hidden"
          aria-hidden="true"
        />

        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
          {/* Facebook-Style Create Post Card */}
          <section
            aria-label="Post composer"
            className="overflow-hidden rounded-xl border border-[#E5E2F5] bg-white lg:col-span-7"
          >
            {/* Author / Audience Header (Facebook pattern) */}
            <div className="flex items-center justify-between gap-3 border-b border-[#F1EFF9] px-4 py-3 sm:px-5">
              <div className="flex min-w-0 items-center gap-3">
                <div
                  aria-hidden="true"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#16132B] text-xs font-bold text-[#D8FA78]"
                >
                  {businessInitial}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-[#16132B]">{businessDisplayName}</p>
                  <p className="truncate text-xs text-[#524E6E]">
                    {selectedTargets.length > 0
                      ? `Posting to ${selectedTargets.map((t) => PLATFORM_META[t].shortLabel).join(", ")}`
                      : "Select a channel icon at top right"}
                  </p>
                </div>
              </div>

              {(caption.trim() || mediaUrls.length > 0 || linkedProductId || note.trim()) && (
                <button
                  type="button"
                  onClick={resetComposer}
                  className="shrink-0 text-xs font-semibold text-[#524E6E] hover:text-[#16132B]"
                >
                  Clear
                </button>
              )}
            </div>

            {/* Post Body: Large Natural Caption Canvas + Inline Multi-Media Dropzone */}
            <div className="space-y-3 p-4 sm:p-5">
              <div>
                <textarea
                  id="composer-caption"
                  aria-label="Post caption"
                  rows={5}
                  maxLength={2200}
                  placeholder={`What's new at ${businessDisplayName}? Share an update, price, or product drop…`}
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  className="w-full resize-y border-0 bg-transparent p-0 text-[15px] leading-relaxed text-[#16132B] placeholder:text-[#7B7699] focus:outline-none"
                />
                <div className="mt-1 flex justify-end">
                  <span className="text-[11px] font-medium text-[#7B7699] tabular-nums">
                    {caption.length.toLocaleString()} / 2,200
                  </span>
                </div>
              </div>

              {/* Inline Uploaded Media Frame / Drag-Drop Multi-Image Uploader */}
              {(mediaUrls.length > 0 || showMediaTray || uploadingMedia) && (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={handleDrop}
                  className={`relative overflow-hidden rounded-xl border transition-colors ${
                    dragActive ? "border-[#6039F5] bg-[#F2EEFE]" : "border-[#E5E2F5] bg-[#F7F6FC]"
                  }`}
                >
                  {uploadProgress && (
                    <div className="flex items-center justify-center gap-2 border-b border-[#E5E2F5] bg-white/90 px-3 py-2 text-xs font-semibold text-[#16132B] tabular-nums">
                      <Loader2
                        size={15}
                        className="shrink-0 animate-spin text-[#6039F5]"
                        aria-hidden="true"
                      />
                      <span>
                        Compressing &amp; uploading {uploadProgress.current} of{" "}
                        {uploadProgress.total}…
                      </span>
                    </div>
                  )}

                  {mediaUrls.length > 0 && mediaType === "image" ? (
                    <div className="p-2">
                      {mediaUrls.length === 1 ? (
                        <div className="relative h-52 w-full overflow-hidden rounded-lg bg-white sm:h-56">
                          <ResilientImage
                            src={mediaUrls[0]!}
                            alt={uploadedFileName || "Uploaded post image"}
                            className="h-full w-full object-cover"
                            fallback={<MediaFallbackBox type="image" label="Uploaded image" />}
                          />
                          <div className="absolute right-2.5 top-2.5 flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={uploadingMedia}
                              onClick={() => fileInputRef.current?.click()}
                              className="inline-flex h-7 items-center gap-1 rounded-md bg-white/95 px-2.5 text-[11px] font-semibold text-[#16132B] shadow-xs hover:bg-white"
                            >
                              <Plus size={12} aria-hidden="true" />
                              <span>Add photos</span>
                            </button>
                            <button
                              type="button"
                              aria-label="Remove image"
                              onClick={() => removeMediaAt(0, "composer")}
                              className="flex h-7 w-7 items-center justify-center rounded-full bg-white/95 text-[#16132B] shadow-xs hover:bg-white"
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div
                          className={`grid gap-1.5 ${
                            mediaUrls.length === 2 ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-3"
                          }`}
                        >
                          {mediaUrls.map((url, idx) => (
                            <div
                              key={`${url}-${idx}`}
                              className={`relative overflow-hidden rounded-lg bg-white ${
                                mediaUrls.length === 2 ? "h-40 sm:h-44" : "h-28 sm:h-32"
                              }`}
                            >
                              <ResilientImage
                                src={url}
                                alt={`Uploaded photo ${idx + 1}`}
                                className="h-full w-full object-cover"
                                fallback={
                                  <MediaFallbackBox type="image" label={`Photo ${idx + 1}`} />
                                }
                              />
                              <button
                                type="button"
                                aria-label={`Remove photo ${idx + 1}`}
                                onClick={() => removeMediaAt(idx, "composer")}
                                className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[#16132B]/80 text-white hover:bg-[#16132B]"
                              >
                                <X size={12} />
                              </button>
                            </div>
                          ))}
                          {mediaUrls.length < MAX_SOCIAL_PHOTOS && (
                            <button
                              type="button"
                              disabled={uploadingMedia}
                              onClick={() => fileInputRef.current?.click()}
                              className={`flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-[#C6C0DE] bg-white/75 text-[#524E6E] transition-colors hover:border-[#6039F5] hover:text-[#6039F5] ${
                                mediaUrls.length === 2 ? "h-40 sm:h-44" : "h-28 sm:h-32"
                              }`}
                            >
                              <ImagePlus size={18} aria-hidden="true" />
                              <span className="text-[11px] font-semibold">Add photos</span>
                            </button>
                          )}
                        </div>
                      )}

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-[#524E6E] tabular-nums">
                        <span>
                          {mediaUrls.length} / {MAX_SOCIAL_PHOTOS} photo
                          {mediaUrls.length === 1 ? "" : "s"}
                          {composerCompressionTotals
                            ? ` · Compressed ${composerCompressionTotals.originalLabel} → ${composerCompressionTotals.compressedLabel} (quality preserved)`
                            : ""}
                        </span>
                        <div className="flex items-center gap-3">
                          {mediaUrls.length < MAX_SOCIAL_PHOTOS && (
                            <button
                              type="button"
                              disabled={uploadingMedia}
                              onClick={() => fileInputRef.current?.click()}
                              className="font-semibold text-[#6039F5] hover:underline"
                            >
                              + Add more
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={clearAttachedMedia}
                            className="font-semibold text-[#B42318] hover:underline"
                          >
                            Clear all
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : mediaUrls.length > 0 && mediaType === "video" ? (
                    <div className="relative flex items-center justify-between gap-3 p-3.5">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[#16132B] text-[#D8FA78]">
                          <Film size={18} aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-[#16132B]">
                            {uploadedFileName || "Uploaded video clip"}
                          </p>
                          <p className="text-[11px] text-[#524E6E] tabular-nums">
                            {composerCompressionTotals
                              ? `Compressed ${composerCompressionTotals.originalLabel} → ${composerCompressionTotals.compressedLabel}`
                              : "Ready to attach to post"}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={uploadingMedia}
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex h-7 items-center rounded-md border border-[#C6C0DE] bg-white px-2.5 text-[11px] font-semibold text-[#16132B]"
                        >
                          Replace
                        </button>
                        <button
                          type="button"
                          aria-label="Remove video"
                          onClick={clearAttachedMedia}
                          className="flex h-7 w-7 items-center justify-center rounded-full border border-[#E5E2F5] bg-white text-[#524E6E]"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  ) : !uploadProgress ? (
                    <div className="relative flex flex-col items-center justify-center px-4 py-7 text-center">
                      <button
                        type="button"
                        aria-label="Close upload tray"
                        onClick={() => setShowMediaTray(false)}
                        className="absolute right-2.5 top-2.5 flex h-7 w-7 items-center justify-center rounded-full bg-white text-[#524E6E] shadow-xs hover:text-[#16132B]"
                      >
                        <X size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="flex flex-col items-center gap-2 focus-visible:outline-none"
                      >
                        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-[#6039F5] shadow-xs">
                          <UploadCloud size={18} aria-hidden="true" />
                        </span>
                        <span className="text-xs font-semibold text-[#16132B]">
                          Add photos or video
                        </span>
                        <span className="text-[11px] text-[#524E6E]">
                          Select up to {MAX_SOCIAL_PHOTOS} photos (auto-compressed in high quality)
                          or 1 video
                        </span>
                      </button>
                    </div>
                  ) : null}
                </div>
              )}

              {/* Optional Inline Expanders Triggered by "Add to your post" */}
              {showProductPicker && (
                <div className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="composer-product"
                      className="text-xs font-semibold text-[#16132B]"
                    >
                      Promote Catalog product
                    </label>
                    {linkedProductId && (
                      <button
                        type="button"
                        onClick={() => setLinkedProductId("")}
                        className="text-[11px] font-semibold text-[#524E6E] hover:text-[#16132B]"
                      >
                        Detach
                      </button>
                    )}
                  </div>
                  <select
                    id="composer-product"
                    value={linkedProductId}
                    onChange={(e) => handleSelectCatalogProduct(e.target.value)}
                    className="field mt-1.5 bg-white text-xs sm:text-sm"
                  >
                    <option value="">Select a product from Catalog…</option>
                    {catalogProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} — {formatNaira(p.price)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {selectedTargets.includes("tiktok") && showTikTokTray && (
                <div className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3.5 py-2.5">
                  <p className="text-xs font-semibold text-[#16132B]">
                    TikTok Business permissions
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-[#28234A]">
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={!tiktokOptions.disableComment}
                        onChange={(e) =>
                          setTiktokOptions((prev) => ({
                            ...prev,
                            disableComment: !e.target.checked,
                          }))
                        }
                      />
                      <span>Comments</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={!tiktokOptions.disableDuet}
                        onChange={(e) =>
                          setTiktokOptions((prev) => ({ ...prev, disableDuet: !e.target.checked }))
                        }
                      />
                      <span>Duet</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={!tiktokOptions.disableStitch}
                        onChange={(e) =>
                          setTiktokOptions((prev) => ({
                            ...prev,
                            disableStitch: !e.target.checked,
                          }))
                        }
                      />
                      <span>Stitch</span>
                    </label>
                  </div>
                </div>
              )}

              {showNoteField && (
                <div>
                  <label
                    htmlFor="composer-note"
                    className="block text-xs font-semibold text-[#16132B]"
                  >
                    Internal campaign note
                  </label>
                  <input
                    id="composer-note"
                    type="text"
                    maxLength={600}
                    placeholder="e.g. Weekend Lagos restock push"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    className="field mt-1 text-xs sm:text-sm"
                  />
                </div>
              )}

              {showMentionTray && (
                <div className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#16132B]">
                      Mention Verified Facebook Page (<code>@[PAGE_ID]</code>)
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowMentionTray(false)}
                      className="text-[11px] font-semibold text-[#524E6E] hover:text-[#16132B]"
                    >
                      Close
                    </button>
                  </div>
                  {pageMentionsApprovedFlag === false && (
                    <p className="rounded-md border border-[#F5D0A9] bg-[#FFFBEB] px-2.5 py-1.5 text-[11px] text-[#7A4A00]">
                      Page Mentions app feature is currently dev-only/unapproved on Meta. Live{" "}
                      <code>@[PAGE_ID]</code> posts require Page Mentions approval in Super Admin.
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={mentionQuery}
                      onChange={(e) => setMentionQuery(e.target.value)}
                      placeholder="Search Facebook Page name or ID…"
                      className="field min-h-[34px] flex-1 bg-white text-xs"
                    />
                    <button
                      type="button"
                      disabled={mentionSearching}
                      onClick={() => void handleSearchPageMentions(mentionQuery)}
                      className="btn btn-ghost btn-sm text-xs"
                    >
                      {mentionSearching ? "Searching…" : "Find Page"}
                    </button>
                  </div>
                  {mentionSuggestions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {mentionSuggestions.map((page) => (
                        <button
                          key={page.id}
                          type="button"
                          onClick={() => insertPageMentionToken(page.id, page.name)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#D9D3F5] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#4C26DC] hover:bg-[#F2EEFE]"
                        >
                          <AtSign size={11} aria-hidden="true" />
                          <span>{page.name}</span>
                          <span className="text-[#7B7699]">({page.id})</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {scheduleEnabled && (
                <div className="rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#16132B]">
                      <Calendar size={14} className="text-[#6039F5]" aria-hidden="true" />
                      Schedule Publish Window
                    </span>
                    <button
                      type="button"
                      onClick={() => setScheduleEnabled(false)}
                      className="text-[11px] font-semibold text-[#524E6E] hover:text-[#16132B]"
                    >
                      Switch to Post Now
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="schedule-dt"
                        className="block text-[11px] font-semibold text-[#524E6E]"
                      >
                        Date &amp; Time
                      </label>
                      <input
                        id="schedule-dt"
                        type="datetime-local"
                        value={scheduledFor}
                        onChange={(e) => setScheduledFor(e.target.value)}
                        className="field mt-1 min-h-[36px] bg-white text-xs"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="schedule-tz"
                        className="block text-[11px] font-semibold text-[#524E6E]"
                      >
                        Timezone
                      </label>
                      <select
                        id="schedule-tz"
                        value={scheduleTimezone}
                        onChange={(e) => setScheduleTimezone(e.target.value)}
                        className="field mt-1 min-h-[36px] bg-white text-xs"
                      >
                        <option value="Africa/Lagos">Africa/Lagos (WAT)</option>
                        <option value="UTC">UTC</option>
                        <option value="Europe/London">Europe/London</option>
                        <option value="America/New_York">America/New_York</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {/* Facebook-Style "Add to your post" Action Tray */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5E2F5] px-3.5 py-2">
                <span className="text-xs font-semibold text-[#16132B]">Add to your post</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={uploadingMedia}
                    onClick={() => fileInputRef.current?.click()}
                    title="Upload photos or video"
                    aria-label="Upload photos or video"
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-[#065F46] transition-colors hover:bg-[#ECFDF5]"
                  >
                    <ImagePlus size={17} aria-hidden="true" />
                    <span className="hidden sm:inline">Photos/Video</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowProductPicker((v) => !v)}
                    aria-expanded={showProductPicker}
                    title="Promote a Catalog product"
                    aria-label="Promote a Catalog product"
                    className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                      showProductPicker || linkedProductId
                        ? "bg-[#F2EEFE] text-[#4C26DC]"
                        : "text-[#6039F5] hover:bg-[#F7F6FC]"
                    }`}
                  >
                    <Package size={16} aria-hidden="true" />
                    <span className="hidden sm:inline">Product</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const next = !showMentionTray;
                      setShowMentionTray(next);
                      if (next && mentionSuggestions.length === 0) {
                        void handleSearchPageMentions("");
                      }
                    }}
                    aria-expanded={showMentionTray}
                    title="Mention a verified Facebook Page (@[PAGE_ID])"
                    aria-label="Mention verified Facebook Page"
                    className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                      showMentionTray
                        ? "bg-[#E0F2FE] text-[#0369A1]"
                        : "text-[#0284C7] hover:bg-[#F0F9FF]"
                    }`}
                  >
                    <AtSign size={15} aria-hidden="true" />
                    <span className="hidden sm:inline">@Page</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setScheduleEnabled((v) => !v)}
                    aria-expanded={scheduleEnabled}
                    title="Schedule post for later"
                    aria-label="Schedule post for later"
                    className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                      scheduleEnabled
                        ? "bg-[#F2EEFE] text-[#4C26DC]"
                        : "text-[#524E6E] hover:bg-[#F7F6FC]"
                    }`}
                  >
                    <Clock size={15} aria-hidden="true" />
                    <span className="hidden sm:inline">Schedule</span>
                  </button>

                  {selectedTargets.includes("tiktok") && (
                    <button
                      type="button"
                      onClick={() => setShowTikTokTray((v) => !v)}
                      aria-expanded={showTikTokTray}
                      title="TikTok interaction settings"
                      aria-label="TikTok interaction settings"
                      className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                        showTikTokTray
                          ? "bg-[#16132B] text-white"
                          : "text-[#16132B] hover:bg-[#F7F6FC]"
                      }`}
                    >
                      <SlidersHorizontal size={15} aria-hidden="true" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowNoteField((v) => !v)}
                    aria-expanded={showNoteField}
                    title="Internal campaign note"
                    aria-label="Internal campaign note"
                    className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                      showNoteField || note.trim()
                        ? "bg-[#FEF3C7] text-[#92400E]"
                        : "text-[#B45309] hover:bg-[#FFFBEB]"
                    }`}
                  >
                    <StickyNote size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {composerNeedsMediaWarning.length > 0 && (
                <p className="rounded-lg border border-[#F5D0A9] bg-[#FFFBEB] px-3 py-2 text-xs text-[#7A4A00]">
                  {composerNeedsMediaWarning.join(" · ")}. You can still save as a Draft now.
                </p>
              )}
            </div>

            {/* Footer Action Strip */}
            <div className="flex items-center gap-2.5 border-t border-[#F1EFF9] bg-[#FAF9FE] px-4 py-3 sm:px-5">
              <button
                type="button"
                disabled={composerBusy !== null || uploadingMedia}
                onClick={() => void handleCreateSubmit("save_draft")}
                className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
              >
                {composerBusy === "draft" && (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                )}
                <span>Save Draft</span>
              </button>

              {scheduleEnabled ? (
                <button
                  type="button"
                  disabled={composerBusy !== null || uploadingMedia}
                  onClick={() => void handleSchedulePostSubmit()}
                  className="btn btn-primary btn-sm flex-1 gap-1.5 whitespace-nowrap"
                >
                  {composerBusy === "schedule" ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Clock size={14} aria-hidden="true" />
                  )}
                  <span>
                    Schedule Post{selectedTargets.length > 0 ? ` (${selectedTargets.length})` : ""}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={composerBusy !== null || uploadingMedia}
                  onClick={() => void handleCreateSubmit("publish")}
                  className="btn btn-primary btn-sm flex-1 gap-1.5 whitespace-nowrap"
                >
                  {composerBusy === "publish" ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Send size={14} aria-hidden="true" />
                  )}
                  <span>
                    Publish{selectedTargets.length > 0 ? ` (${selectedTargets.length})` : ""}
                  </span>
                </button>
              )}
            </div>
          </section>

          {/* Compact Live Feed Preview Card */}
          <aside className="space-y-3 lg:sticky lg:top-6 lg:col-span-5">
            <div className="overflow-hidden rounded-xl border border-[#E5E2F5] bg-white">
              <div className="flex items-center justify-between border-b border-[#F1EFF9] px-4 py-2.5">
                <h2 className="text-xs font-bold text-[#16132B]">Post preview</h2>
                <div className="flex items-center gap-1.5">
                  {selectedTargets.map((t) => (
                    <OfficialChannelIcon key={t} platform={t} size={16} />
                  ))}
                </div>
              </div>

              <div className="p-4">
                <div className="flex items-center gap-2.5">
                  <div
                    aria-hidden="true"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#16132B] text-[11px] font-bold text-[#D8FA78]"
                  >
                    {businessInitial}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-[#16132B]">
                      {businessDisplayName}
                    </p>
                    <p className="text-[11px] text-[#524E6E]">Just now</p>
                  </div>
                </div>

                <div className="mt-3">
                  {caption.trim() ? (
                    <p className="whitespace-pre-line break-words text-xs leading-relaxed text-[#16132B] sm:text-[13px]">
                      {caption}
                    </p>
                  ) : (
                    <p className="text-xs text-[#7B7699]">
                      Your caption and product details will preview here as you write.
                    </p>
                  )}
                </div>

                {mediaUrls.length > 0 && mediaType === "image" && (
                  <div className="mt-3 overflow-hidden rounded-lg border border-[#E5E2F5] bg-[#F7F6FC]">
                    {mediaUrls.length === 1 ? (
                      <div className="aspect-[16/10]">
                        <ResilientImage
                          src={mediaUrls[0]!}
                          alt="Live post preview"
                          className="h-full w-full object-cover"
                          fallback={<MediaFallbackBox type="image" label="Image preview" />}
                        />
                      </div>
                    ) : mediaUrls.length === 2 ? (
                      <div className="grid grid-cols-2 gap-1">
                        {mediaUrls.map((url, idx) => (
                          <div key={`${url}-prev-${idx}`} className="aspect-square">
                            <ResilientImage
                              src={url}
                              alt={`Preview ${idx + 1}`}
                              className="h-full w-full object-cover"
                              fallback={
                                <MediaFallbackBox type="image" label={`Photo ${idx + 1}`} />
                              }
                            />
                          </div>
                        ))}
                      </div>
                    ) : mediaUrls.length === 3 ? (
                      <div className="grid grid-cols-2 gap-1">
                        <div className="col-span-2 aspect-[16/9]">
                          <ResilientImage
                            src={mediaUrls[0]!}
                            alt="Preview 1"
                            className="h-full w-full object-cover"
                            fallback={<MediaFallbackBox type="image" label="Photo 1" />}
                          />
                        </div>
                        {mediaUrls.slice(1, 3).map((url, idx) => (
                          <div key={`${url}-prev-${idx + 1}`} className="aspect-square">
                            <ResilientImage
                              src={url}
                              alt={`Preview ${idx + 2}`}
                              className="h-full w-full object-cover"
                              fallback={
                                <MediaFallbackBox type="image" label={`Photo ${idx + 2}`} />
                              }
                            />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-1">
                        {mediaUrls.slice(0, 4).map((url, idx) => {
                          const extraCount = mediaUrls.length - 4;
                          return (
                            <div key={`${url}-prev-${idx}`} className="relative aspect-square">
                              <ResilientImage
                                src={url}
                                alt={`Preview ${idx + 1}`}
                                className="h-full w-full object-cover"
                                fallback={
                                  <MediaFallbackBox type="image" label={`Photo ${idx + 1}`} />
                                }
                              />
                              {idx === 3 && extraCount > 0 && (
                                <div className="absolute inset-0 flex items-center justify-center bg-[#16132B]/55 text-base font-bold text-white tabular-nums">
                                  +{extraCount}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {mediaUrls.length > 0 && mediaType === "video" && (
                  <div className="mt-3 flex h-28 flex-col items-center justify-center rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-center">
                    <Film size={20} className="text-[#4C26DC]" aria-hidden="true" />
                    <p className="mt-1.5 max-w-full truncate text-xs font-semibold text-[#16132B]">
                      {uploadedFileName || "Video attachment ready"}
                    </p>
                  </div>
                )}

                {selectedProductOption && (
                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#F1EFF9] pt-2.5 text-xs">
                    <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-[#4C26DC]">
                      <Package size={12} className="shrink-0" aria-hidden="true" />
                      <span className="truncate">{selectedProductOption.name}</span>
                    </span>
                    <span className="shrink-0 font-bold text-[#16132B] tabular-nums">
                      {formatNaira(selectedProductOption.price)}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </aside>
        </div>
      </AppShell>
    );
  }

  // =========================================================================
  // Main Social Studio View (Compact Cards + Mobile-Polished Content Library)
  // =========================================================================
  return (
    <AppShell
      title="Social Studio"
      intro="Sync live posts, track engagement, edit captions, and publish across your social channels."
      headerAction={
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:items-center">
          <button
            type="button"
            disabled={syncingLive || isLoading}
            onClick={() => void handleSyncLivePosts()}
            className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
          >
            {syncingLive ? (
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={14} aria-hidden="true" />
            )}
            <span>{syncingLive ? "Syncing…" : "Sync Posts"}</span>
          </button>
          <button
            type="button"
            onClick={openCreatePage}
            className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap"
          >
            <Plus size={15} aria-hidden="true" />
            <span>Create post</span>
          </button>
        </div>
      }
    >
      {toast && (
        <div
          role={toast.kind === "error" ? "alert" : "status"}
          aria-live="polite"
          className={`mb-4 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs font-medium sm:text-sm ${
            toast.kind === "error"
              ? "border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]"
              : "border-[#D9D3F5] bg-white text-[#16132B]"
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            {toast.kind === "error" ? (
              <AlertTriangle size={15} className="shrink-0 text-[#B42318]" aria-hidden="true" />
            ) : (
              <CheckCircle2 size={15} className="shrink-0 text-[#6039F5]" aria-hidden="true" />
            )}
            <span className="break-words">{toast.text}</span>
          </div>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {(permissionAlert ||
        (workspace?.permissionIssues && Object.keys(workspace.permissionIssues).length > 0)) && (
        <div
          role="alert"
          className="mb-4 space-y-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#991B1B]"
        >
          {permissionAlert && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold">{permissionAlert.text}</p>
                {permissionAlert.missingPermissions &&
                  permissionAlert.missingPermissions.length > 0 && (
                    <p className="mt-0.5 font-mono text-[11px]">
                      Missing: {permissionAlert.missingPermissions.join(", ")}
                    </p>
                  )}
              </div>
              <Link
                to="/settings"
                search={{
                  tab: "channels",
                  permissions: permissionAlert.channel,
                  reconnect: permissionAlert.channel,
                }}
                className="btn btn-sm shrink-0 border border-[#FECACA] bg-white font-semibold text-[#B42318] whitespace-nowrap"
              >
                Reconnect in Settings
              </Link>
            </div>
          )}
          {workspace?.permissionIssues &&
            Object.entries(workspace.permissionIssues).map(([plat, issue]) => {
              if (!issue || (plat !== "facebook" && plat !== "instagram")) return null;
              return (
                <div key={plat} className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold">
                      {PLATFORM_META[plat].label}: {issue.error}
                    </p>
                    {issue.missingPermissions && issue.missingPermissions.length > 0 && (
                      <p className="mt-0.5 font-mono text-[11px]">
                        Missing: {issue.missingPermissions.join(", ")}
                      </p>
                    )}
                  </div>
                  <Link
                    to="/settings"
                    search={{
                      tab: "channels",
                      permissions: plat,
                      reconnect: plat,
                      ...(issue.capability ? { capabilities: issue.capability } : {}),
                    }}
                    className="btn btn-sm shrink-0 border border-[#FECACA] bg-white font-semibold text-[#B42318] whitespace-nowrap"
                  >
                    Fix permissions in Settings
                  </Link>
                </div>
              );
            })}
        </div>
      )}

      {error && (
        <div className="mb-4 rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-4 text-sm text-[#991B1B]">
          <p className="font-semibold">Unable to load Social Studio</p>
          <p className="mt-1">{error instanceof Error ? error.message : "Unexpected error."}</p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="btn btn-ghost btn-sm mt-3"
          >
            Retry
          </button>
        </div>
      )}

      <div className="space-y-4">
        {/* Compact 4-Column Tabular KPI Strip */}
        <div className="grid grid-cols-2 overflow-hidden rounded-xl border border-[#E5E2F5] bg-white sm:grid-cols-4 sm:divide-x sm:divide-[#F1EFF9]">
          <div className="border-b border-r border-[#F1EFF9] px-3.5 py-2.5 sm:border-b-0 sm:border-r-0 sm:px-4 sm:py-3">
            <p className="text-[11px] font-medium text-[#524E6E]">Total posts</p>
            <p className="mt-0.5 text-lg font-bold text-[#16132B] tabular-nums sm:text-xl">
              {items.length}
            </p>
          </div>
          <div className="border-b border-[#F1EFF9] px-3.5 py-2.5 sm:border-b-0 sm:px-4 sm:py-3">
            <p className="text-[11px] font-medium text-[#524E6E]">Published</p>
            <p className="mt-0.5 text-lg font-bold text-[#065F46] tabular-nums sm:text-xl">
              {stats.publishedCount}
            </p>
          </div>
          <div className="border-r border-[#F1EFF9] px-3.5 py-2.5 sm:border-r-0 sm:px-4 sm:py-3">
            <p className="text-[11px] font-medium text-[#524E6E]">Drafts</p>
            <p className="mt-0.5 text-lg font-bold text-[#4C26DC] tabular-nums sm:text-xl">
              {stats.draftCount}
            </p>
          </div>
          <div className="px-3.5 py-2.5 sm:px-4 sm:py-3">
            <p className="text-[11px] font-medium text-[#524E6E]">Needs attention</p>
            <p className="mt-0.5 text-lg font-bold text-[#8A5300] tabular-nums sm:text-xl">
              {stats.attentionCount}
            </p>
          </div>
        </div>

        {/* M03: Scheduled Queue & Incoming Page @Mentions Bar */}
        <div className="rounded-xl border border-[#E5E2F5] bg-white p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setStudioMetaTab((t) => (t === "scheduled" ? "none" : "scheduled"))}
                className={`btn btn-sm gap-1.5 text-xs ${
                  studioMetaTab === "scheduled" ? "btn-primary" : "btn-ghost"
                }`}
              >
                <Clock size={13} aria-hidden="true" />
                <span>Scheduled Queue ({scheduledAndMentions?.scheduledPosts?.length ?? 0})</span>
              </button>
              <button
                type="button"
                onClick={() => setStudioMetaTab((t) => (t === "mentions" ? "none" : "mentions"))}
                className={`btn btn-sm gap-1.5 text-xs ${
                  studioMetaTab === "mentions" ? "btn-primary" : "btn-ghost"
                }`}
              >
                <AtSign size={13} aria-hidden="true" />
                <span>
                  Incoming @Mentions ({scheduledAndMentions?.incomingMentions?.length ?? 0})
                </span>
              </button>
            </div>
            <button
              type="button"
              disabled={runningDuePosts}
              onClick={() => void handleRunDueScheduledPosts()}
              className="btn btn-ghost btn-sm text-xs"
            >
              {runningDuePosts ? "Refreshing…" : "Refresh scheduled status"}
            </button>
          </div>

          {studioMetaTab === "scheduled" && (
            <div className="mt-3 space-y-2 border-t border-[#F1EFF9] pt-3">
              {!scheduledAndMentions?.scheduledPosts?.length ? (
                <p className="text-xs text-[#524E6E]">
                  No scheduled posts yet. Use <strong>Create post → Schedule</strong> to queue timed
                  posts.
                </p>
              ) : (
                scheduledAndMentions.scheduledPosts.map((sp) => (
                  <div
                    key={sp.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-[#16132B]">
                        {sp.caption || "(Media post)"}
                      </p>
                      <p className="text-[11px] text-[#524E6E]">
                        {formatDateTime(sp.scheduledFor)} ({sp.timezone}) · {sp.targets.join(", ")}{" "}
                        · <strong className="uppercase">{sp.status}</strong>
                      </p>
                    </div>
                    {sp.status === "scheduled" && (
                      <button
                        type="button"
                        disabled={cancelingPostId === sp.id}
                        onClick={() => void handleCancelScheduledPost(sp.id)}
                        className="btn btn-ghost btn-sm text-xs text-[#B42318]"
                      >
                        {cancelingPostId === sp.id ? "Canceling…" : "Cancel"}
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {studioMetaTab === "mentions" && (
            <div className="mt-3 space-y-2.5 border-t border-[#F1EFF9] pt-3">
              {scheduledAndMentions && !scheduledAndMentions.pageMentionsApproved && (
                <p className="rounded-lg border border-[#F5D0A9] bg-[#FFFBEB] px-3 py-1.5 text-[11px] text-[#7A4A00]">
                  Page Mentions app feature is not yet approved on Meta; webhook mentions and
                  replies will execute locally once enabled.
                </p>
              )}
              {!scheduledAndMentions?.incomingMentions?.length ? (
                <p className="text-xs text-[#524E6E]">
                  No incoming Facebook Page @mentions recorded yet.
                </p>
              ) : (
                scheduledAndMentions.incomingMentions.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] p-3 text-xs space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#16132B]">{m.authorName}</span>
                      <span className="text-[11px] text-[#524E6E]">
                        {formatDateTime(m.createdAt)} · {m.replied ? "Replied" : "Open"}
                      </span>
                    </div>
                    <p className="text-[#28234A]">{m.message}</p>
                    {m.replyMessage ? (
                      <p className="rounded bg-white px-2.5 py-1.5 text-[11px] text-[#065F46]">
                        <strong>Reply sent:</strong> {m.replyMessage}
                      </p>
                    ) : (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={mentionReplyText[m.id] || ""}
                          onChange={(e) =>
                            setMentionReplyText((prev) => ({ ...prev, [m.id]: e.target.value }))
                          }
                          placeholder="Reply to this @mention…"
                          className="field min-h-[34px] flex-1 bg-white text-xs"
                        />
                        <button
                          type="button"
                          disabled={
                            replyingMentionId === m.id || !(mentionReplyText[m.id] || "").trim()
                          }
                          onClick={() => void handleReplyIncomingMention(m.id)}
                          className="btn btn-primary btn-sm text-xs"
                        >
                          {replyingMentionId === m.id ? "Sending…" : "Reply"}
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Compact Unified Content Library */}
        <section
          aria-labelledby="library-heading"
          className="overflow-hidden rounded-xl border border-[#E5E2F5] bg-white"
        >
          <div className="border-b border-[#F1EFF9] p-3.5 sm:p-4">
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-baseline justify-between gap-2 sm:block">
                <h2 id="library-heading" className="text-sm font-bold text-[#16132B] sm:text-base">
                  Content library
                </h2>
                <p className="text-[11px] text-[#524E6E] tabular-nums">
                  {filteredItems.length} shown
                  {workspace?.lastSyncedAt
                    ? ` · Synced ${formatDateTime(workspace.lastSyncedAt)}`
                    : ""}
                </p>
              </div>

              <div className="relative w-full sm:w-64">
                <Search
                  size={14}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7B7699]"
                />
                <input
                  type="search"
                  aria-label="Search posts"
                  placeholder="Search caption or product…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="field min-h-[38px] pl-8 text-xs sm:text-sm"
                />
              </div>
            </div>

            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div
                className="flex items-center gap-1 overflow-x-auto rounded-lg bg-[#F7F6FC] p-1"
                role="group"
                aria-label="Filter by status"
              >
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "published", label: "Published" },
                    { id: "draft", label: "Drafts" },
                    { id: "attention", label: "Attention" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={statusFilter === tab.id}
                    onClick={() => setStatusFilter(tab.id)}
                    className={`min-h-[30px] shrink-0 rounded-md px-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                      statusFilter === tab.id
                        ? "bg-white text-[#16132B] shadow-xs"
                        : "text-[#524E6E] hover:text-[#16132B]"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div
                className="flex items-center gap-1 overflow-x-auto rounded-lg bg-[#F7F6FC] p-1"
                role="group"
                aria-label="Filter by channel"
              >
                {(["all", "facebook", "instagram", "tiktok"] as const).map((plat) => (
                  <button
                    key={plat}
                    type="button"
                    aria-pressed={platformFilter === plat}
                    onClick={() => setPlatformFilter(plat)}
                    className={`min-h-[30px] shrink-0 rounded-md px-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                      platformFilter === plat
                        ? "bg-[#16132B] text-white"
                        : "text-[#524E6E] hover:text-[#16132B]"
                    }`}
                  >
                    {plat === "all" ? "All Channels" : PLATFORM_META[plat].shortLabel}
                  </button>
                ))}
              </div>
            </div>

            {workspace?.syncNotices && Object.keys(workspace.syncNotices).length > 0 && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 py-2 text-xs text-[#28234A]">
                <div className="space-y-0.5">
                  {Object.entries(workspace.syncNotices).map(([plat, msg]) => (
                    <p key={plat}>
                      <strong className="font-semibold">
                        {PLATFORM_META[plat as SocialPublishPlatform]?.label ?? plat}:
                      </strong>{" "}
                      {msg}
                    </p>
                  ))}
                </div>
                <Link
                  to="/settings"
                  search={{ tab: "channels" }}
                  className="shrink-0 font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
                >
                  Channel Settings
                </Link>
              </div>
            )}
          </div>

          {isLoading ? (
            <div className="divide-y divide-[#F1EFF9]" aria-busy="true">
              {[1, 2, 3].map((i) => (
                <div key={i} className="p-3.5 sm:p-4">
                  <div className="h-16 animate-pulse rounded-lg bg-[#F7F6FC]" />
                </div>
              ))}
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm font-semibold text-[#16132B]">
                {items.length === 0
                  ? "No posts created or synced yet"
                  : "No posts match the selected filters"}
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-[#524E6E]">
                {items.length === 0
                  ? "Create your first post with uploaded photos or videos, or sync existing posts from your connected accounts."
                  : "Adjust your search terms or reset filters to view all posts."}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {items.length === 0 ? (
                  <>
                    <button
                      type="button"
                      onClick={openCreatePage}
                      className="btn btn-primary btn-sm gap-1.5"
                    >
                      <Plus size={14} aria-hidden="true" />
                      <span>Create post</span>
                    </button>
                    <button
                      type="button"
                      disabled={syncingLive}
                      onClick={() => void handleSyncLivePosts()}
                      className="btn btn-ghost btn-sm gap-1.5"
                    >
                      <RefreshCw size={14} aria-hidden="true" />
                      <span>Sync Posts</span>
                    </button>
                  </>
                ) : (
                  hasActiveFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setStatusFilter("all");
                        setPlatformFilter("all");
                        setSearchQuery("");
                      }}
                      className="btn btn-ghost btn-sm"
                    >
                      Reset filters
                    </button>
                  )
                )}
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[#F1EFF9]">
              {filteredItems.map((item) => {
                const mediaList = getSocialItemMediaUrls(item);
                const safeImg = item.mediaType === "image" ? mediaList[0] : undefined;
                const safeVid = item.mediaType === "video" ? mediaList[0] : undefined;

                const timestampText = item.publishedAt
                  ? formatDateTime(item.publishedAt)
                  : formatDateTime(item.updatedAt);

                return (
                  <article
                    key={item.id}
                    className="p-3.5 transition-colors hover:bg-[#FAF9FE] sm:p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#524E6E]">
                        <StatusText status={item.status} />
                        <span aria-hidden="true">·</span>
                        <div className="inline-flex flex-wrap items-center gap-2">
                          {item.targets.map((platform) => {
                            const chRes = item.channelResults[platform];
                            const pMeta = PLATFORM_META[platform];
                            return (
                              <span
                                key={platform}
                                className="inline-flex items-center gap-1 font-semibold text-[#16132B]"
                              >
                                <OfficialChannelIcon platform={platform} size={14} />
                                <span className="hidden sm:inline">{pMeta.shortLabel}</span>
                                {chRes?.status === "failed" && (
                                  <XCircle
                                    size={11}
                                    className="text-[#B42318]"
                                    aria-label="Failed"
                                  />
                                )}
                              </span>
                            );
                          })}
                        </div>
                        {timestampText && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{timestampText}</span>
                          </>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditModal(item)}
                          aria-label="Edit post"
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                        >
                          <Pencil size={12} aria-hidden="true" />
                          <span className="hidden sm:inline">Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openDeleteModal(item)}
                          aria-label="Delete post"
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[#E5B8B2] bg-white px-2 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
                        >
                          <Trash2 size={12} aria-hidden="true" />
                          <span className="hidden sm:inline">Delete</span>
                        </button>
                      </div>
                    </div>

                    <div className="mt-2.5 flex gap-3">
                      {safeImg && (
                        <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] sm:h-16 sm:w-16">
                          <ResilientImage
                            src={safeImg}
                            alt="Post thumbnail"
                            className="h-full w-full object-cover"
                            fallback={<MediaFallbackBox type="image" label="Image" />}
                          />
                          {mediaList.length > 1 && (
                            <span className="absolute bottom-0.5 right-0.5 rounded bg-[#16132B]/80 px-1 py-0.5 text-[10px] font-bold leading-none text-white tabular-nums">
                              +{mediaList.length - 1}
                            </span>
                          )}
                        </div>
                      )}
                      {!safeImg && safeVid && (
                        <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-[#E5E2F5] sm:h-16 sm:w-16">
                          <MediaFallbackBox type="video" label="Video" />
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-3 whitespace-pre-line break-words text-[13.5px] leading-snug text-[#16132B]">
                          {item.caption || "(No caption provided)"}
                        </p>

                        {(item.linkedProductName || item.note || mediaList.length > 1) && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#524E6E]">
                            {mediaList.length > 1 && item.mediaType === "image" && (
                              <span className="font-semibold text-[#16132B] tabular-nums">
                                {mediaList.length} photos
                              </span>
                            )}
                            {item.linkedProductName && (
                              <span className="inline-flex items-center gap-1 font-semibold text-[#4C26DC]">
                                <Package size={11} aria-hidden="true" />
                                <span>
                                  {item.linkedProductName}
                                  {item.linkedProductPrice !== undefined
                                    ? ` · ${formatNaira(item.linkedProductPrice)}`
                                    : ""}
                                </span>
                              </span>
                            )}
                            {item.note && <span>Note: {item.note}</span>}
                          </div>
                        )}
                      </div>
                    </div>

                    {(item.targets.some(
                      (plat) =>
                        (item.channelResults[plat]?.status === "failed" &&
                          item.channelResults[plat]?.error) ||
                        (item.channelResults[plat]?.status === "published" &&
                          item.channelResults[plat]?.permalink &&
                          isSafeHttpOrLocalUrl(item.channelResults[plat]?.permalink ?? "")),
                    ) ||
                      item.metrics) && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#F7F6FC] pt-2 text-[11px]">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          {item.targets.map((plat) => {
                            const res = item.channelResults[plat];
                            if (!res) return null;
                            if (res.status === "failed" && res.error) {
                              return (
                                <span key={plat} className="text-[#B42318]">
                                  <strong>{PLATFORM_META[plat].shortLabel}:</strong> {res.error}
                                </span>
                              );
                            }
                            if (
                              res.status === "published" &&
                              res.permalink &&
                              isSafeHttpOrLocalUrl(res.permalink)
                            ) {
                              return (
                                <a
                                  key={plat}
                                  href={res.permalink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
                                >
                                  <span>View on {PLATFORM_META[plat].shortLabel}</span>
                                  <ExternalLink size={11} aria-hidden="true" />
                                </a>
                              );
                            }
                            return null;
                          })}
                        </div>

                        {item.metrics && (
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#524E6E] tabular-nums">
                            {item.metrics.views !== undefined && (
                              <span>{item.metrics.views.toLocaleString()} views</span>
                            )}
                            {item.metrics.likes !== undefined && (
                              <span>
                                {item.metrics.views !== undefined ? "· " : ""}
                                {item.metrics.likes.toLocaleString()} likes
                              </span>
                            )}
                            {item.metrics.comments !== undefined && (
                              <span>· {item.metrics.comments.toLocaleString()} comments</span>
                            )}
                            {item.metrics.shares !== undefined && (
                              <span>· {item.metrics.shares.toLocaleString()} shares</span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Hidden File Input for Edit Modal Multi-Upload */}
      <input
        ref={editFileInputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
        onChange={(e) => handleFileInputChange(e, "edit")}
        className="hidden"
        aria-hidden="true"
      />

      {/* Edit / Update Modal */}
      {editingItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/45 p-4 backdrop-blur-[2px]"
          onClick={() => !savingEdit && setEditingItem(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Update social post"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-[520px] overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-5 shadow-xl"
          >
            <div className="flex items-start justify-between gap-4 border-b border-[#F1EFF9] pb-3.5">
              <div>
                <h3 className="text-base font-bold text-[#16132B]">Update post</h3>
                <p className="mt-0.5 text-xs text-[#524E6E]">
                  Edit caption, media, or target channels, or publish a saved draft.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => !savingEdit && setEditingItem(null)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
              >
                <X size={16} />
              </button>
            </div>

            {(editingFacebookLive || editingIgOrTikTokLive) && (
              <div className="mt-3.5 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs leading-relaxed text-[#28234A]">
                {editingFacebookLive && (
                  <p>
                    <strong>Facebook Page:</strong> Saving caption edits updates your live Facebook
                    Page post directly.
                  </p>
                )}
                {editingIgOrTikTokLive && (
                  <p className={editingFacebookLive ? "mt-1" : ""}>
                    <strong>Instagram &amp; TikTok Business:</strong> Neither API permits remote
                    caption edits on already-published media; changes are saved locally.
                  </p>
                )}
              </div>
            )}

            <div className="mt-4 space-y-3.5">
              <div>
                <span className="block text-xs font-semibold text-[#16132B]">Target channels</span>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {(["facebook", "instagram", "tiktok"] as const).map((platform) => {
                    const active = editTargets.includes(platform);
                    return (
                      <button
                        key={platform}
                        type="button"
                        onClick={() => toggleEditTarget(platform)}
                        aria-pressed={active}
                        className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold whitespace-nowrap ${
                          active
                            ? "border-[#6039F5] bg-[#F2EEFE] text-[#4C26DC]"
                            : "border-[#E5E2F5] bg-white text-[#524E6E]"
                        }`}
                      >
                        <OfficialChannelIcon platform={platform} size={15} />
                        <span>{PLATFORM_META[platform].shortLabel}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label
                  htmlFor="edit-product"
                  className="block text-xs font-semibold text-[#16132B]"
                >
                  Linked Catalog product
                </label>
                <select
                  id="edit-product"
                  value={editProductId}
                  onChange={(e) => setEditProductId(e.target.value)}
                  className="field mt-1 text-sm"
                >
                  <option value="">No linked product</option>
                  {catalogProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — {formatNaira(p.price)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#16132B]">
                    Attached media
                    {editMediaType === "image" && editMediaUrls.length > 0
                      ? ` (${editMediaUrls.length}/${MAX_SOCIAL_PHOTOS})`
                      : ""}
                  </span>
                  <div className="flex items-center gap-2.5">
                    {(editMediaType !== "image" || editMediaUrls.length < MAX_SOCIAL_PHOTOS) && (
                      <button
                        type="button"
                        disabled={editUploadingMedia}
                        onClick={() => editFileInputRef.current?.click()}
                        className="text-xs font-semibold text-[#6039F5] hover:underline"
                      >
                        {editUploadProgress
                          ? `Uploading ${editUploadProgress.current}/${editUploadProgress.total}…`
                          : editMediaUrls.length > 0 && editMediaType === "image"
                            ? "Add photos"
                            : editMediaUrls.length > 0
                              ? "Replace video"
                              : "Upload photos/video"}
                      </button>
                    )}
                    {editMediaUrls.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditMediaType("text");
                          setEditMediaUrls([]);
                          setEditMediaStats([]);
                        }}
                        className="text-xs font-semibold text-[#B42318] hover:underline"
                      >
                        Remove all
                      </button>
                    )}
                  </div>
                </div>

                {editMediaUrls.length > 0 && editMediaType === "image" && (
                  <div className="mt-1.5 space-y-1.5">
                    <div
                      className={`grid gap-1.5 ${
                        editMediaUrls.length === 1 ? "grid-cols-1" : "grid-cols-3"
                      }`}
                    >
                      {editMediaUrls.map((url, idx) => (
                        <div
                          key={`${url}-edit-${idx}`}
                          className={`relative overflow-hidden rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] ${
                            editMediaUrls.length === 1 ? "h-32" : "h-24"
                          }`}
                        >
                          <ResilientImage
                            src={url}
                            alt={`Attached image ${idx + 1}`}
                            className="h-full w-full object-cover"
                            fallback={<MediaFallbackBox type="image" label={`Photo ${idx + 1}`} />}
                          />
                          <button
                            type="button"
                            aria-label={`Remove photo ${idx + 1}`}
                            onClick={() => removeMediaAt(idx, "edit")}
                            className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-[#16132B]/80 text-white hover:bg-[#16132B]"
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                    {editCompressionTotals && (
                      <p className="text-[11px] text-[#524E6E] tabular-nums">
                        Compressed {editCompressionTotals.originalLabel} →{" "}
                        {editCompressionTotals.compressedLabel} (quality preserved)
                      </p>
                    )}
                  </div>
                )}

                {editMediaUrls.length > 0 && editMediaType === "video" && (
                  <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 py-2 text-xs text-[#16132B]">
                    <Film size={15} className="text-[#4C26DC]" aria-hidden="true" />
                    <span className="truncate font-medium">
                      Video attachment ready
                      {editCompressionTotals
                        ? ` (${editCompressionTotals.originalLabel} → ${editCompressionTotals.compressedLabel})`
                        : ""}
                    </span>
                  </div>
                )}
              </div>

              <div>
                <label
                  htmlFor="edit-caption"
                  className="block text-xs font-semibold text-[#16132B]"
                >
                  Caption
                </label>
                <textarea
                  id="edit-caption"
                  rows={4}
                  maxLength={2200}
                  value={editCaption}
                  onChange={(e) => setEditCaption(e.target.value)}
                  className="field mt-1 text-sm"
                />
              </div>

              {editTargets.includes("tiktok") && (
                <div className="flex flex-wrap gap-4 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs text-[#28234A]">
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={!editTiktokOptions.disableComment}
                      onChange={(e) =>
                        setEditTiktokOptions((prev) => ({
                          ...prev,
                          disableComment: !e.target.checked,
                        }))
                      }
                    />
                    <span>Comments</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={!editTiktokOptions.disableDuet}
                      onChange={(e) =>
                        setEditTiktokOptions((prev) => ({
                          ...prev,
                          disableDuet: !e.target.checked,
                        }))
                      }
                    />
                    <span>Duet</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={!editTiktokOptions.disableStitch}
                      onChange={(e) =>
                        setEditTiktokOptions((prev) => ({
                          ...prev,
                          disableStitch: !e.target.checked,
                        }))
                      }
                    />
                    <span>Stitch</span>
                  </label>
                </div>
              )}

              <div>
                <label htmlFor="edit-note" className="block text-xs font-semibold text-[#16132B]">
                  Campaign note
                </label>
                <input
                  id="edit-note"
                  type="text"
                  maxLength={600}
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  className="field mt-1 text-sm"
                />
              </div>
            </div>

            <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-[#F1EFF9] pt-3.5">
              <button
                type="button"
                disabled={savingEdit !== null}
                onClick={() => setEditingItem(null)}
                className="btn btn-ghost btn-sm whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingEdit !== null || editUploadingMedia}
                onClick={() => void handleSaveEdit(false)}
                className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
              >
                {savingEdit === "save" && (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                )}
                <span>Save Changes</span>
              </button>
              {editingItem.status !== "published" && (
                <button
                  type="button"
                  disabled={savingEdit !== null || editUploadingMedia}
                  onClick={() => void handleSaveEdit(true)}
                  className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap"
                >
                  {savingEdit === "publish" ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Send size={14} aria-hidden="true" />
                  )}
                  <span>Save &amp; Publish</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/45 p-4 backdrop-blur-[2px]"
          onClick={() => !deletingBusy && setDeletingItem(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Delete social post"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[420px] rounded-2xl border border-[#E5E2F5] bg-white p-5 shadow-xl"
          >
            <h3 className="text-base font-bold text-[#16132B]">Delete this post?</h3>
            <p className="mt-1.5 text-sm text-[#524E6E]">
              This removes the post record from your Social Studio library.
            </p>

            {deletingFacebookRemote && (
              <label className="mt-3 flex items-start gap-2 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs text-[#16132B]">
                <input
                  type="checkbox"
                  checked={deleteRemoteAlso}
                  onChange={(e) => setDeleteRemoteAlso(e.target.checked)}
                  className="mt-0.5"
                />
                <span>Also delete this live post from your connected Facebook Page</span>
              </label>
            )}

            {deletingIgOrTikTokRemote && (
              <p className="mt-3 rounded-lg border border-[#F5D0A9] bg-[#FFFBEB] p-3 text-xs leading-relaxed text-[#7A4A00]">
                Instagram and TikTok Business APIs do not permit third-party apps to delete live
                media remotely; remove it directly inside the Instagram or TikTok app if needed.
              </p>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={deletingBusy}
                onClick={() => setDeletingItem(null)}
                className="btn btn-ghost btn-sm whitespace-nowrap"
              >
                Keep Post
              </button>
              <button
                type="button"
                disabled={deletingBusy}
                onClick={() => void handleConfirmDelete()}
                className="min-h-[38px] rounded-lg bg-[#B42318] px-4 text-xs font-semibold text-white hover:bg-[#912018] disabled:opacity-60 whitespace-nowrap"
              >
                {deletingBusy ? "Deleting…" : "Delete Post"}
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="mt-8 border-t border-border pt-6"><SchedulerPanel /></div>
    </AppShell>
  );
}
