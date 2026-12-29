import { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Film,
  Image as ImageIcon,
  Images,
  Link2,
  Loader2,
  MoveLeft,
  MoveRight,
  Plus,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import {
  compressSocialPhoto,
  compressSocialVideo,
  formatBytesLabel,
} from "@/lib/media-compression";
import {
  formatAdCurrencyMinor,
  majorBudgetToMinor,
  type MetaAdCallToActionType,
  type MetaAdFormat,
  type MetaAdMediaItem,
  type MetaAssetRecord,
} from "@/lib/meta-capabilities";
import { META_CTA_TYPES } from "@/lib/meta-ads";
import { uploadSocialMedia } from "@/lib/storefront-sync";

const MAX_CAROUSEL_IMAGES = 10;
const ACCEPTED_IMAGE_TYPES = "image/jpeg,image/png,image/webp,image/gif";
const ACCEPTED_VIDEO_TYPES = "video/mp4,video/quicktime,video/webm";

const CTA_LABELS: Record<MetaAdCallToActionType, string> = {
  SHOP_NOW: "Shop now",
  LEARN_MORE: "Learn more",
  SIGN_UP: "Sign up",
  ORDER_NOW: "Order now",
  CONTACT_US: "Contact us",
  MESSAGE_PAGE: "Send message",
  SEND_WHATSAPP_MESSAGE: "Send WhatsApp message",
  GET_QUOTE: "Get quote",
  BOOK_TRAVEL: "Book now",
};

const FORMAT_OPTIONS: Array<{
  id: MetaAdFormat;
  label: string;
  sub: string;
  icon: typeof ImageIcon;
}> = [
  { id: "single_image", label: "Single image", sub: "1 photo", icon: ImageIcon },
  { id: "carousel", label: "Carousel", sub: "2–10 photos", icon: Images },
  { id: "video", label: "Video", sub: "MP4, MOV, WebM", icon: Film },
];

type PreviewPlacement = "facebook" | "instagram" | "story";

interface UploadingEntry {
  id: string;
  name: string;
  kind: "image" | "video";
  progress?: number;
}

export interface AdCreativeStudioProps {
  adName: string;
  onAdNameChange: (v: string) => void;
  pageId: string;
  onPageIdChange: (v: string) => void;
  instagramActorId: string;
  onInstagramActorIdChange: (v: string) => void;
  connectedFbPages: MetaAssetRecord[];
  connectedIgAccounts: MetaAssetRecord[];
  adFormat: MetaAdFormat;
  onAdFormatChange: (fmt: MetaAdFormat) => void;
  mediaItems: MetaAdMediaItem[];
  onMediaItemsChange: (items: MetaAdMediaItem[]) => void;
  mediaUrl: string;
  onMediaUrlChange: (v: string) => void;
  primaryText: string;
  onPrimaryTextChange: (v: string) => void;
  headline: string;
  onHeadlineChange: (v: string) => void;
  description: string;
  onDescriptionChange: (v: string) => void;
  destinationUrl: string;
  onDestinationUrlChange: (v: string) => void;
  displayLink: string;
  onDisplayLinkChange: (v: string) => void;
  ctaType: MetaAdCallToActionType;
  onCtaTypeChange: (v: MetaAdCallToActionType) => void;
  urlTags: string;
  onUrlTagsChange: (v: string) => void;
  summaryObjectiveLabel: string;
  summaryDestinationLabel: string;
  summaryPromotedObject: string;
  budgetAmountMajor: number;
  budgetType: "daily" | "lifetime";
  budgetStrategy: "adset" | "campaign";
  activeCurrency: string;
  busy?: boolean;
}

function makeMediaId(): string {
  return `adm_${typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID().slice(0, 10) : Date.now().toString(36)}`;
}

function isSafeDisplayUrl(url: string | undefined): boolean {
  if (!url) return false;
  const clean = url.trim();
  return clean.startsWith("/api/catalog/media/") || /^https:\/\//i.test(clean);
}

export function AdCreativeStudio({
  adName,
  onAdNameChange,
  pageId,
  onPageIdChange,
  instagramActorId,
  onInstagramActorIdChange,
  connectedFbPages,
  connectedIgAccounts,
  adFormat,
  onAdFormatChange,
  mediaItems,
  onMediaItemsChange,
  mediaUrl,
  onMediaUrlChange,
  primaryText,
  onPrimaryTextChange,
  headline,
  onHeadlineChange,
  description,
  onDescriptionChange,
  destinationUrl,
  onDestinationUrlChange,
  displayLink,
  onDisplayLinkChange,
  ctaType,
  onCtaTypeChange,
  urlTags,
  onUrlTagsChange,
  summaryObjectiveLabel,
  summaryDestinationLabel,
  summaryPromotedObject,
  budgetAmountMajor,
  budgetType,
  budgetStrategy,
  activeCurrency,
  busy = false,
}: AdCreativeStudioProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const thumbInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState<UploadingEntry[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [showTracking, setShowTracking] = useState(Boolean(urlTags.trim()));
  const [externalUrlDraft, setExternalUrlDraft] = useState("");
  const [selectedCardIdx, setSelectedCardIdx] = useState(0);
  const [previewPlacement, setPreviewPlacement] = useState<PreviewPlacement>("facebook");
  const [previewSlide, setPreviewSlide] = useState(0);
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const [brokenPreviewIds, setBrokenPreviewIds] = useState<Record<string, boolean>>({});

  const activePage = useMemo(
    () => connectedFbPages.find((p) => p.assetId === pageId) ?? connectedFbPages[0] ?? null,
    [connectedFbPages, pageId],
  );
  const activeIg = useMemo(
    () => connectedIgAccounts.find((ig) => ig.assetId === instagramActorId) ?? null,
    [connectedIgAccounts, instagramActorId],
  );

  const imageItems = useMemo(() => mediaItems.filter((m) => m.kind === "image"), [mediaItems]);
  const videoItem = useMemo(() => mediaItems.find((m) => m.kind === "video") ?? null, [mediaItems]);
  const safeSelectedCardIdx = Math.min(selectedCardIdx, Math.max(0, imageItems.length - 1));
  const safePreviewSlide = Math.min(previewSlide, Math.max(0, imageItems.length - 1));

  const previewDisplayLink = useMemo(() => {
    if (displayLink.trim()) return displayLink.trim();
    try {
      return new URL(destinationUrl).hostname;
    } catch {
      return "selliboo.com.ng";
    }
  }, [displayLink, destinationUrl]);

  const effectivePreviewImage = useMemo(() => {
    if (adFormat === "carousel") {
      return imageItems[safePreviewSlide]?.url || "";
    }
    if (adFormat === "video") {
      return videoItem?.thumbnailUrl || "";
    }
    if (imageItems[0]?.url) return imageItems[0].url;
    return isSafeDisplayUrl(mediaUrl) ? mediaUrl.trim() : "";
  }, [adFormat, imageItems, mediaUrl, safePreviewSlide, videoItem]);

  const activePreviewCard = adFormat === "carousel" ? imageItems[safePreviewSlide] : undefined;
  const activeCardHeadline = activePreviewCard?.headline?.trim() || headline || "Your headline";
  const activeCardDescription =
    activePreviewCard?.description?.trim() || description.trim() || "";
  const activeCardLink = useMemo(() => {
    if (activePreviewCard?.destinationUrl?.trim()) {
      try {
        return new URL(activePreviewCard.destinationUrl.trim()).hostname;
      } catch {
        return previewDisplayLink;
      }
    }
    return previewDisplayLink;
  }, [activePreviewCard, previewDisplayLink]);

  function handleFormatSwitch(next: MetaAdFormat) {
    setUploadError(null);
    onAdFormatChange(next);
    if (next === "single_image" && imageItems.length > 1) {
      const keep = imageItems[0]!;
      onMediaItemsChange([keep]);
      onMediaUrlChange(keep.url);
      setPreviewSlide(0);
      setSelectedCardIdx(0);
    } else if (next === "carousel" && videoItem) {
      const imgs = imageItems;
      onMediaItemsChange(imgs);
      onMediaUrlChange(imgs[0]?.url || "");
    } else if (next === "video" && !videoItem) {
      onMediaItemsChange([]);
      onMediaUrlChange("");
    }
  }

  async function processFiles(rawFiles: FileList | File[]) {
    const files = Array.from(rawFiles);
    if (files.length === 0) return;
    setUploadError(null);

    const hasVideoFile = files.some((f) => f.type.startsWith("video/"));
    const photoFiles = files.filter((f) => f.type.startsWith("image/"));
    const videoFiles = files.filter((f) => f.type.startsWith("video/"));

    if (photoFiles.length === 0 && videoFiles.length === 0) {
      setUploadError("Please select JPG, PNG, WebP, or GIF photos, or an MP4/MOV/WebM video.");
      return;
    }

    // Switching formats cleanly based on what the user chose to upload
    let nextFormat: MetaAdFormat = adFormat;
    if (hasVideoFile) {
      nextFormat = "video";
      onAdFormatChange("video");
    } else if (photoFiles.length > 1 || (adFormat === "single_image" && imageItems.length + photoFiles.length > 1)) {
      nextFormat = "carousel";
      onAdFormatChange("carousel");
    } else if (adFormat === "video" && photoFiles.length > 0 && videoFiles.length === 0) {
      nextFormat = "single_image";
      onAdFormatChange("single_image");
    }

    if (nextFormat === "video") {
      const file = videoFiles[0]!;
      if (file.size > 18 * 1024 * 1024) {
        setUploadError("Video must be 18 MB or smaller. Trim or export as compressed MP4.");
        return;
      }
      const tempId = makeMediaId();
      setUploading([{ id: tempId, name: file.name, kind: "video", progress: 10 }]);
      try {
        const prepared = await compressSocialVideo(file, (pct) => {
          setUploading([{ id: tempId, name: file.name, kind: "video", progress: pct }]);
        });
        const uploaded = await uploadSocialMedia({
          kind: "video",
          mimeType: prepared.mimeType,
          base64Data: prepared.base64Data,
          label: file.name.slice(0, 80),
        });
        if (uploaded.error || !uploaded.url) {
          setUploadError(uploaded.error || "Could not upload video.");
          return;
        }
        const item: MetaAdMediaItem = {
          id: tempId,
          kind: "video",
          url: uploaded.url,
          label: file.name.slice(0, 80),
          mimeType: uploaded.mimeType || prepared.mimeType,
          sizeBytes: prepared.compressedBytes,
        };
        onMediaItemsChange([item]);
        onMediaUrlChange(item.url);
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : "Could not process video.");
      } finally {
        setUploading([]);
      }
      return;
    }

    // Photo uploads (single or multiple)
    const baseImages = nextFormat === "carousel" ? [...imageItems] : [];
    const remainingSlots = MAX_CAROUSEL_IMAGES - baseImages.length;
    if (remainingSlots <= 0) {
      setUploadError(`Meta Carousel ads support up to ${MAX_CAROUSEL_IMAGES} photos.`);
      return;
    }
    const queue = photoFiles.slice(0, remainingSlots);
    if (photoFiles.length > remainingSlots) {
      setUploadError(
        `Added first ${remainingSlots} photo${remainingSlots === 1 ? "" : "s"} (Meta Carousel maximum is ${MAX_CAROUSEL_IMAGES}).`,
      );
    }

    const tempEntries: UploadingEntry[] = queue.map((f) => ({
      id: makeMediaId(),
      name: f.name,
      kind: "image",
    }));
    setUploading(tempEntries);

    const added: MetaAdMediaItem[] = [];
    const failures: string[] = [];

    for (let i = 0; i < queue.length; i++) {
      const file = queue[i]!;
      const entry = tempEntries[i]!;
      try {
        const compressed = await compressSocialPhoto(file);
        const uploaded = await uploadSocialMedia({
          kind: "image",
          mimeType: compressed.mimeType,
          base64Data: compressed.base64Data,
          label: file.name.slice(0, 80),
        });
        if (uploaded.error || !uploaded.url) {
          failures.push(`${file.name}: ${uploaded.error || "Upload failed"}`);
        } else {
          added.push({
            id: entry.id,
            kind: "image",
            url: uploaded.url,
            label: file.name.slice(0, 80),
            mimeType: uploaded.mimeType || compressed.mimeType,
            sizeBytes: compressed.compressedBytes,
          });
        }
      } catch (err) {
        failures.push(`${file.name}: ${err instanceof Error ? err.message : "Could not read photo"}`);
      }
      setUploading((cur) => cur.filter((x) => x.id !== entry.id));
    }

    if (added.length > 0) {
      const nextItems = nextFormat === "carousel" ? [...baseImages, ...added] : [added[0]!];
      onMediaItemsChange(nextItems);
      onMediaUrlChange(nextItems[0]!.url);
      if (nextFormat === "carousel") {
        setSelectedCardIdx(Math.max(0, nextItems.length - 1));
      } else {
        setSelectedCardIdx(0);
        setPreviewSlide(0);
      }
    }
    if (failures.length > 0) {
      setUploadError(failures[0]!);
    }
  }

  async function processVideoThumbnail(file: File | undefined) {
    if (!file || !videoItem) return;
    if (!file.type.startsWith("image/")) {
      setUploadError("Cover thumbnail must be a JPG, PNG, or WebP image.");
      return;
    }
    setUploadError(null);
    const entryId = makeMediaId();
    setUploading([{ id: entryId, name: `Cover: ${file.name}`, kind: "image" }]);
    try {
      const compressed = await compressSocialPhoto(file);
      const uploaded = await uploadSocialMedia({
        kind: "image",
        mimeType: compressed.mimeType,
        base64Data: compressed.base64Data,
        label: `Cover ${file.name}`.slice(0, 80),
      });
      if (uploaded.error || !uploaded.url) {
        setUploadError(uploaded.error || "Could not upload thumbnail.");
        return;
      }
      const nextItems = mediaItems.map((m) =>
        m.id === videoItem.id ? { ...m, thumbnailUrl: uploaded.url } : m,
      );
      onMediaItemsChange(nextItems);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Could not process cover thumbnail.");
    } finally {
      setUploading([]);
    }
  }

  function handleAddExternalUrl() {
    const clean = externalUrlDraft.trim();
    if (!clean) return;
    try {
      const parsed = new URL(clean);
      if (parsed.protocol !== "https:") {
        setUploadError("External media URL must start with https://");
        return;
      }
    } catch {
      setUploadError("Enter a valid https:// media URL.");
      return;
    }
    setUploadError(null);
    if (adFormat === "video") {
      const item: MetaAdMediaItem = {
        id: makeMediaId(),
        kind: "video",
        url: clean,
        label: "External video URL",
      };
      onMediaItemsChange([item]);
      onMediaUrlChange(clean);
    } else if (adFormat === "carousel") {
      if (imageItems.length >= MAX_CAROUSEL_IMAGES) {
        setUploadError(`Meta Carousel ads support up to ${MAX_CAROUSEL_IMAGES} photos.`);
        return;
      }
      const nextItems = [
        ...imageItems,
        { id: makeMediaId(), kind: "image" as const, url: clean, label: "External image" },
      ];
      onMediaItemsChange(nextItems);
      onMediaUrlChange(nextItems[0]!.url);
      setSelectedCardIdx(nextItems.length - 1);
    } else {
      const item: MetaAdMediaItem = {
        id: makeMediaId(),
        kind: "image",
        url: clean,
        label: "External image",
      };
      onMediaItemsChange([item]);
      onMediaUrlChange(clean);
    }
    setExternalUrlDraft("");
    setShowUrlInput(false);
  }

  function removeMediaItem(id: string) {
    const next = mediaItems.filter((m) => m.id !== id);
    onMediaItemsChange(next);
    onMediaUrlChange(next[0]?.url || "");
    setSelectedCardIdx((cur) => Math.max(0, Math.min(cur, next.length - 1)));
    setPreviewSlide((cur) => Math.max(0, Math.min(cur, next.length - 1)));
  }

  function moveCarouselItem(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= imageItems.length) return;
    const copy = [...imageItems];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved!);
    onMediaItemsChange(copy);
    onMediaUrlChange(copy[0]!.url);
    setSelectedCardIdx(target);
    setPreviewSlide(target);
  }

  function updateCardField(
    id: string,
    patch: Partial<Pick<MetaAdMediaItem, "headline" | "description" | "destinationUrl">>,
  ) {
    onMediaItemsChange(mediaItems.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  }

  const captionNeedsExpand = primaryText.length > 125;
  const displayedCaption =
    captionExpanded || !captionNeedsExpand
      ? primaryText || "Write a clear message highlighting what customers will love."
      : `${primaryText.slice(0, 125).trimEnd()}…`;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* LEFT COLUMN: CREATIVE CONTENT STUDIO */}
      <div className="space-y-5 lg:col-span-7">
        {/* Section 1: Ad Identity */}
        <section className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5">
          <div className="mb-3.5">
            <h3 className="text-sm font-semibold text-[#16132B]">Ad identity</h3>
            <p className="text-xs text-[#524E6E]">
              Choose the Page and optional Instagram profile shown on your ads.
            </p>
          </div>
          <div className="space-y-3">
            <div>
              <label
                htmlFor="ad-studio-name"
                className="mb-1 block text-xs font-semibold text-[#16132B]"
              >
                Ad name
              </label>
              <input
                id="ad-studio-name"
                required
                value={adName}
                onChange={(e) => onAdNameChange(e.target.value)}
                placeholder="e.g. Lagos New Arrivals — Carousel"
                className="field text-sm"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="ad-studio-page"
                  className="mb-1 block text-xs font-semibold text-[#16132B]"
                >
                  Facebook Page
                </label>
                <select
                  id="ad-studio-page"
                  value={pageId}
                  onChange={(e) => onPageIdChange(e.target.value)}
                  className="field text-sm"
                  required
                >
                  {connectedFbPages.length === 0 ? (
                    <option value="">No authorized Page connected</option>
                  ) : (
                    connectedFbPages.map((p) => (
                      <option key={p.assetId} value={p.assetId}>
                        {p.name}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div>
                <label
                  htmlFor="ad-studio-ig"
                  className="mb-1 block text-xs font-semibold text-[#16132B]"
                >
                  Instagram account
                </label>
                <select
                  id="ad-studio-ig"
                  value={instagramActorId}
                  onChange={(e) => onInstagramActorIdChange(e.target.value)}
                  className="field text-sm"
                >
                  <option value="">Use Facebook Page only</option>
                  {connectedIgAccounts.map((ig) => (
                    <option key={ig.assetId} value={ig.assetId}>
                      {ig.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </section>

        {/* Section 2: Ad Format & Media Upload */}
        <section className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5">
          <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#16132B]">Format and media</h3>
              <p className="text-xs text-[#524E6E]">
                Upload high-quality photos or a short video straight from your device.
              </p>
            </div>
            <span className="text-xs text-[#524E6E] tabular-nums">
              {adFormat === "carousel"
                ? `${imageItems.length}/${MAX_CAROUSEL_IMAGES} photos`
                : adFormat === "video"
                  ? videoItem
                    ? "1/1 video"
                    : "0/1 video"
                  : imageItems.length > 0 || mediaUrl.trim()
                    ? "1/1 photo"
                    : "Optional"}
            </span>
          </div>

          {/* Segmented format picker */}
          <div
            className="mb-4 grid grid-cols-3 gap-1 rounded-lg bg-[#F3F1FA] p-1"
            role="radiogroup"
            aria-label="Ad media format"
          >
            {FORMAT_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = adFormat === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => handleFormatSwitch(opt.id)}
                  className={`flex min-h-[44px] cursor-pointer flex-col items-center justify-center rounded-md px-2 py-1.5 text-center transition-colors ${
                    active
                      ? "bg-white text-[#16132B] shadow-xs"
                      : "text-[#524E6E] hover:text-[#16132B]"
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
                    <Icon size={14} className={active ? "text-[#6039F5]" : ""} aria-hidden="true" />
                    <span>{opt.label}</span>
                  </span>
                  <span className="text-[11px] text-[#524E6E]">{opt.sub}</span>
                </button>
              );
            })}
          </div>

          {/* Dropzone */}
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            multiple={adFormat !== "video"}
            accept={
              adFormat === "video"
                ? ACCEPTED_VIDEO_TYPES
                : `${ACCEPTED_IMAGE_TYPES},${ACCEPTED_VIDEO_TYPES}`
            }
            onChange={(e) => {
              if (e.target.files) void processFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <input
            ref={thumbInputRef}
            type="file"
            className="hidden"
            accept={ACCEPTED_IMAGE_TYPES}
            onChange={(e) => {
              void processVideoThumbnail(e.target.files?.[0]);
              e.target.value = "";
            }}
          />

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (e.dataTransfer.files?.length) {
                void processFiles(e.dataTransfer.files);
              }
            }}
            className={`rounded-xl border border-dashed p-5 text-center transition-colors ${
              dragging
                ? "border-[#6039F5] bg-[#F2EEFE]"
                : "border-[#C6C0DE] bg-[#FAF9FE] hover:border-[#6039F5]/60"
            }`}
          >
            <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-lg bg-white text-[#6039F5] shadow-xs">
              {uploading.length > 0 ? (
                <Loader2 size={18} className="animate-spin" aria-hidden="true" />
              ) : (
                <Upload size={18} aria-hidden="true" />
              )}
            </div>
            <p className="text-sm font-semibold text-[#16132B]">
              {adFormat === "video"
                ? "Drop your ad video here"
                : adFormat === "carousel"
                  ? "Drop multiple photos for your carousel"
                  : "Drop a photo or choose files from your device"}
            </p>
            <p className="mt-1 text-xs text-[#524E6E]">
              {adFormat === "video"
                ? "MP4, MOV, or WebM · Up to 18 MB · 1:1 or 9:16 recommended"
                : "JPG, PNG, WebP, or GIF · Select 2+ photos to build a carousel automatically"}
            </p>
            <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                disabled={busy || uploading.length > 0}
                onClick={() => fileInputRef.current?.click()}
                className="btn btn-primary btn-sm inline-flex items-center gap-1.5"
              >
                <Plus size={14} aria-hidden="true" />
                <span>
                  {adFormat === "video"
                    ? videoItem
                      ? "Replace video"
                      : "Upload video"
                    : adFormat === "carousel" && imageItems.length > 0
                      ? "Add more photos"
                      : "Upload media"}
                </span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowUrlInput((cur) => !cur)}
                className="btn btn-ghost btn-sm inline-flex items-center gap-1.5"
              >
                <Link2 size={14} aria-hidden="true" />
                <span>Paste URL</span>
              </button>
            </div>
          </div>

          {showUrlInput && (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                type="url"
                value={externalUrlDraft}
                onChange={(e) => setExternalUrlDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddExternalUrl();
                  }
                }}
                placeholder={
                  adFormat === "video"
                    ? "https://your-cdn.com/promo-video.mp4"
                    : "https://your-cdn.com/product-photo.jpg"
                }
                className="field flex-1 text-sm"
              />
              <button
                type="button"
                onClick={handleAddExternalUrl}
                className="btn btn-secondary btn-sm shrink-0"
              >
                Add media
              </button>
            </div>
          )}

          {uploadError && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{uploadError}</span>
            </div>
          )}

          {uploading.length > 0 && (
            <div className="mt-3 space-y-1.5">
              {uploading.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 border-b border-[#E5E2F5] py-2 text-xs text-[#524E6E]"
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <Loader2 size={13} className="shrink-0 animate-spin text-[#6039F5]" />
                    <span className="truncate font-medium text-[#16132B]">{item.name}</span>
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {item.progress !== undefined ? `${item.progress}%` : "Uploading…"}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Uploaded media list: Video */}
          {adFormat === "video" && videoItem && (
            <div className="mt-4 space-y-3 border-t border-[#E5E2F5] pt-4">
              <div className="overflow-hidden rounded-lg bg-[#16132B]">
                <video
                  src={videoItem.url}
                  poster={videoItem.thumbnailUrl}
                  controls
                  playsInline
                  preload="metadata"
                  className="max-h-64 w-full object-contain"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="min-w-0 text-[#524E6E]">
                  <span className="font-semibold text-[#16132B]">
                    {videoItem.label || "Ad video"}
                  </span>
                  {videoItem.sizeBytes ? (
                    <span className="tabular-nums">
                      {" "}
                      · {formatBytesLabel(videoItem.sizeBytes)}
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={uploading.length > 0}
                    onClick={() => thumbInputRef.current?.click()}
                    className="btn btn-ghost btn-sm text-xs"
                  >
                    {videoItem.thumbnailUrl ? "Change cover" : "Add cover photo"}
                  </button>
                  <button
                    type="button"
                    onClick={() => removeMediaItem(videoItem.id)}
                    aria-label="Remove video"
                    className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#B42318] hover:bg-[#FEF3F2]"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Uploaded media list: Single image or Carousel */}
          {adFormat !== "video" && imageItems.length > 0 && (
            <div className="mt-4 space-y-3 border-t border-[#E5E2F5] pt-4">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {imageItems.map((item, idx) => {
                  const selected = idx === safeSelectedCardIdx;
                  const broken = brokenPreviewIds[item.id];
                  return (
                    <div
                      key={item.id}
                      className={`group relative overflow-hidden rounded-lg border transition-colors ${
                        selected ? "border-[#6039F5] ring-1 ring-[#6039F5]" : "border-[#E5E2F5]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCardIdx(idx);
                          setPreviewSlide(idx);
                        }}
                        className="block aspect-square w-full cursor-pointer overflow-hidden bg-[#F3F1FA]"
                        aria-label={`Edit photo ${idx + 1}`}
                      >
                        {broken ? (
                          <div className="flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-[11px] text-[#524E6E]">
                            <ImageIcon size={18} aria-hidden="true" />
                            <span>Image {idx + 1}</span>
                          </div>
                        ) : (
                          <img
                            src={item.url}
                            alt={item.label || `Ad photo ${idx + 1}`}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenPreviewIds((prev) => ({ ...prev, [item.id]: true }))
                            }
                            className="h-full w-full object-cover"
                          />
                        )}
                      </button>

                      <div className="flex items-center justify-between gap-1 bg-white px-2 py-1.5 text-[11px] text-[#524E6E]">
                        <span className="truncate font-semibold text-[#16132B] tabular-nums">
                          {adFormat === "carousel" ? `Card ${idx + 1}` : "Cover"}
                        </span>
                        <div className="flex items-center gap-0.5">
                          {adFormat === "carousel" && (
                            <>
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveCarouselItem(idx, -1)}
                                aria-label={`Move card ${idx + 1} left`}
                                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded hover:bg-[#F3F1FA] disabled:opacity-30"
                              >
                                <MoveLeft size={12} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === imageItems.length - 1}
                                onClick={() => moveCarouselItem(idx, 1)}
                                aria-label={`Move card ${idx + 1} right`}
                                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded hover:bg-[#F3F1FA] disabled:opacity-30"
                              >
                                <MoveRight size={12} aria-hidden="true" />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => removeMediaItem(item.id)}
                            aria-label={`Remove photo ${idx + 1}`}
                            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[#B42318] hover:bg-[#FEF3F2]"
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Per-card editor for Carousel ads */}
              {adFormat === "carousel" && imageItems[safeSelectedCardIdx] && (
                <div className="space-y-2.5 border-t border-[#E5E2F5] pt-3">
                  <p className="text-xs font-semibold text-[#16132B] tabular-nums">
                    Card {safeSelectedCardIdx + 1} details (optional overrides)
                  </p>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[#524E6E]">
                        Card headline
                      </label>
                      <input
                        maxLength={120}
                        value={imageItems[safeSelectedCardIdx]!.headline ?? ""}
                        onChange={(e) =>
                          updateCardField(imageItems[safeSelectedCardIdx]!.id, {
                            headline: e.target.value,
                          })
                        }
                        placeholder={headline || "Defaults to main headline"}
                        className="field text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[#524E6E]">
                        Card description
                      </label>
                      <input
                        maxLength={250}
                        value={imageItems[safeSelectedCardIdx]!.description ?? ""}
                        onChange={(e) =>
                          updateCardField(imageItems[safeSelectedCardIdx]!.id, {
                            description: e.target.value,
                          })
                        }
                        placeholder={description || "Short product detail"}
                        className="field text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#524E6E]">
                      Card destination URL (https://)
                    </label>
                    <input
                      type="url"
                      value={imageItems[safeSelectedCardIdx]!.destinationUrl ?? ""}
                      onChange={(e) =>
                        updateCardField(imageItems[safeSelectedCardIdx]!.id, {
                          destinationUrl: e.target.value,
                        })
                      }
                      placeholder={destinationUrl || "Defaults to main destination URL"}
                      className="field text-xs"
                    />
                  </div>
                </div>
              )}

              {adFormat === "carousel" && imageItems.length < 2 && (
                <p className="text-xs font-medium text-[#92400E]">
                  Add at least 1 more photo to complete your carousel (minimum 2 photos).
                </p>
              )}
            </div>
          )}
        </section>

        {/* Section 3: Ad Copy & Destination */}
        <section className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5">
          <div className="mb-3.5">
            <h3 className="text-sm font-semibold text-[#16132B]">Ad copy and call to action</h3>
            <p className="text-xs text-[#524E6E]">
              Lead with the benefit, keep headlines concise, and link directly to your offer.
            </p>
          </div>
          <div className="space-y-3.5">
            <div>
              <label
                htmlFor="ad-studio-primary-text"
                className="mb-1 flex items-center justify-between text-xs font-semibold text-[#16132B]"
              >
                <span>Primary text</span>
                <span className="font-normal text-[#524E6E] tabular-nums">
                  {primaryText.length}/500
                </span>
              </label>
              <textarea
                id="ad-studio-primary-text"
                required
                rows={3}
                maxLength={500}
                value={primaryText}
                onChange={(e) => onPrimaryTextChange(e.target.value)}
                placeholder="Tell customers what makes this offer worth tapping now."
                className="field text-sm leading-relaxed"
              />
              <p className="mt-1 text-[11px] text-[#524E6E]">
                Meta typically shows the first 125 characters before &ldquo;See more&rdquo;.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="ad-studio-headline"
                  className="mb-1 flex items-center justify-between text-xs font-semibold text-[#16132B]"
                >
                  <span>Headline</span>
                  <span className="font-normal text-[#524E6E] tabular-nums">
                    {headline.length}/120
                  </span>
                </label>
                <input
                  id="ad-studio-headline"
                  required
                  maxLength={120}
                  value={headline}
                  onChange={(e) => onHeadlineChange(e.target.value)}
                  placeholder="Short, clear offer headline"
                  className="field text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="ad-studio-cta"
                  className="mb-1 block text-xs font-semibold text-[#16132B]"
                >
                  Call to action button
                </label>
                <select
                  id="ad-studio-cta"
                  value={ctaType}
                  onChange={(e) => onCtaTypeChange(e.target.value as MetaAdCallToActionType)}
                  className="field text-sm"
                >
                  {META_CTA_TYPES.map((cta) => (
                    <option key={cta} value={cta}>
                      {CTA_LABELS[cta] || cta.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="ad-studio-description"
                className="mb-1 flex items-center justify-between text-xs font-semibold text-[#16132B]"
              >
                <span>Description</span>
                <span className="font-normal text-[#524E6E]">Optional</span>
              </label>
              <input
                id="ad-studio-description"
                maxLength={250}
                value={description}
                onChange={(e) => onDescriptionChange(e.target.value)}
                placeholder="e.g. Same-day delivery in Lagos · Pay on checkout"
                className="field text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="ad-studio-dest-url"
                  className="mb-1 block text-xs font-semibold text-[#16132B]"
                >
                  Destination URL
                </label>
                <input
                  id="ad-studio-dest-url"
                  type="url"
                  required
                  value={destinationUrl}
                  onChange={(e) => onDestinationUrlChange(e.target.value)}
                  placeholder="https://selliboo.com.ng/shop"
                  className="field text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="ad-studio-display-link"
                  className="mb-1 block text-xs font-semibold text-[#16132B]"
                >
                  Display link
                </label>
                <input
                  id="ad-studio-display-link"
                  value={displayLink}
                  onChange={(e) => onDisplayLinkChange(e.target.value)}
                  placeholder="selliboo.com.ng"
                  className="field text-sm"
                />
              </div>
            </div>

            <div className="border-t border-[#E5E2F5] pt-3">
              <button
                type="button"
                onClick={() => setShowTracking((cur) => !cur)}
                className="text-xs font-semibold text-[#4C26DC] hover:underline"
              >
                {showTracking ? "Hide tracking parameters" : "Add URL tracking parameters (UTM)"}
              </button>
              {showTracking && (
                <div className="mt-2">
                  <label
                    htmlFor="ad-studio-url-tags"
                    className="mb-1 block text-[11px] font-medium text-[#524E6E]"
                  >
                    URL parameters
                  </label>
                  <input
                    id="ad-studio-url-tags"
                    value={urlTags}
                    onChange={(e) => onUrlTagsChange(e.target.value)}
                    placeholder="utm_source=meta&utm_medium=paid_social&utm_campaign=launch"
                    className="field font-mono text-xs"
                  />
                </div>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* RIGHT COLUMN: LIVE MULTI-PLACEMENT PREVIEW */}
      <div className="space-y-4 lg:col-span-5">
        <div className="lg:sticky lg:top-0 space-y-4">
          <div className="rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[#16132B]">Live ad preview</h3>
              <div
                className="inline-flex items-center gap-0.5 rounded-lg bg-[#ECE9F7] p-0.5"
                role="tablist"
                aria-label="Ad placement preview"
              >
                {(
                  [
                    { id: "facebook", label: "Feed" },
                    { id: "instagram", label: "Instagram" },
                    { id: "story", label: "Story" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={previewPlacement === tab.id}
                    onClick={() => setPreviewPlacement(tab.id)}
                    className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      previewPlacement === tab.id
                        ? "bg-white text-[#16132B] shadow-2xs"
                        : "text-[#524E6E] hover:text-[#16132B]"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {previewPlacement === "story" ? (
              <div className="relative mx-auto aspect-[9/14] max-w-[270px] overflow-hidden rounded-2xl bg-[#16132B] shadow-sm">
                {adFormat === "video" && videoItem ? (
                  <video
                    src={videoItem.url}
                    poster={videoItem.thumbnailUrl}
                    muted
                    playsInline
                    controls
                    className="h-full w-full object-cover"
                  />
                ) : effectivePreviewImage ? (
                  <img
                    src={effectivePreviewImage}
                    alt="Story ad preview"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#2B2259] via-[#1B1738] to-[#121024] p-6 text-center text-white/80">
                    <ImageIcon size={24} className="mb-2 opacity-80" aria-hidden="true" />
                    <p className="text-xs font-medium">Upload photo or video to preview Story</p>
                  </div>
                )}

                <div className="pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/70 to-transparent p-3.5 text-white">
                  <div className="flex items-center gap-2">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#6039F5] text-[11px] font-bold">
                      {(activeIg?.name || activePage?.name || "S").slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0 leading-tight">
                      <p className="truncate text-xs font-semibold">
                        {activeIg?.name || activePage?.name || "Your Brand"}
                      </p>
                      <p className="text-[10px] text-white/80">Sponsored</p>
                    </div>
                  </div>
                </div>

                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-4 pt-12 text-white">
                  <p className="line-clamp-2 text-xs leading-snug text-white/95">
                    {primaryText || "Your primary ad text appears here."}
                  </p>
                  <div className="mt-3 rounded-lg bg-white px-3 py-2 text-center text-xs font-bold text-[#16132B]">
                    {CTA_LABELS[ctaType]}
                  </div>
                </div>
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-[#E5E2F5] bg-white">
                {/* Header */}
                <div className="flex items-center gap-2.5 px-3.5 py-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#6039F5] text-xs font-bold text-white">
                    {(previewPlacement === "instagram"
                      ? activeIg?.name || activePage?.name || "S"
                      : activePage?.name || "S"
                    )
                      .slice(0, 1)
                      .toUpperCase()}
                  </div>
                  <div className="min-w-0 leading-tight">
                    <p className="truncate text-xs font-semibold text-[#16132B]">
                      {previewPlacement === "instagram"
                        ? activeIg?.name || activePage?.name || "Your Instagram"
                        : activePage?.name || "Facebook Page"}
                    </p>
                    <p className="text-[11px] text-[#524E6E]">Sponsored</p>
                  </div>
                </div>

                {/* Facebook caption sits above media */}
                {previewPlacement === "facebook" && (
                  <p className="px-3.5 pb-2.5 text-xs leading-relaxed text-[#16132B] whitespace-pre-wrap">
                    {displayedCaption}{" "}
                    {captionNeedsExpand && !captionExpanded && (
                      <button
                        type="button"
                        onClick={() => setCaptionExpanded(true)}
                        className="cursor-pointer font-semibold text-[#524E6E] hover:underline"
                      >
                        See more
                      </button>
                    )}
                  </p>
                )}

                {/* Media Canvas */}
                <div className="relative bg-[#F3F1FA]">
                  {adFormat === "video" && videoItem ? (
                    <video
                      src={videoItem.url}
                      poster={videoItem.thumbnailUrl}
                      controls
                      muted
                      playsInline
                      preload="metadata"
                      className="aspect-[4/3] w-full bg-[#16132B] object-contain"
                    />
                  ) : effectivePreviewImage ? (
                    <div
                      className={`w-full overflow-hidden ${previewPlacement === "instagram" ? "aspect-square" : "aspect-[16/10]"}`}
                    >
                      <img
                        src={effectivePreviewImage}
                        alt="Ad creative preview"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    </div>
                  ) : (
                    <div className="flex aspect-[16/10] w-full flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-[#F2EEFE] to-[#ECE7FA] p-6 text-center text-[#524E6E]">
                      {adFormat === "video" ? (
                        <Film size={22} className="text-[#6039F5]" aria-hidden="true" />
                      ) : adFormat === "carousel" ? (
                        <Images size={22} className="text-[#6039F5]" aria-hidden="true" />
                      ) : (
                        <ImageIcon size={22} className="text-[#6039F5]" aria-hidden="true" />
                      )}
                      <span className="text-xs font-medium">
                        {adFormat === "video"
                          ? "Upload a video to preview"
                          : adFormat === "carousel"
                            ? "Upload 2–10 photos to preview carousel"
                            : "Upload a photo to preview"}
                      </span>
                    </div>
                  )}

                  {/* Carousel controls */}
                  {adFormat === "carousel" && imageItems.length > 1 && (
                    <>
                      <button
                        type="button"
                        aria-label="Previous carousel card"
                        onClick={() =>
                          setPreviewSlide((cur) => (cur - 1 + imageItems.length) % imageItems.length)
                        }
                        className="absolute left-2 top-1/2 flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-white/90 text-[#16132B] shadow-sm hover:bg-white"
                      >
                        <ChevronLeft size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Next carousel card"
                        onClick={() => setPreviewSlide((cur) => (cur + 1) % imageItems.length)}
                        className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-white/90 text-[#16132B] shadow-sm hover:bg-white"
                      >
                        <ChevronRight size={15} aria-hidden="true" />
                      </button>
                      <div className="absolute bottom-2 right-2 rounded-md bg-black/65 px-2 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                        {safePreviewSlide + 1} / {imageItems.length}
                      </div>
                    </>
                  )}
                </div>

                {/* Instagram CTA bar */}
                {previewPlacement === "instagram" ? (
                  <div className="space-y-2 border-t border-[#E5E2F5] px-3.5 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-[#16132B]">
                        {CTA_LABELS[ctaType]}
                      </span>
                      <ChevronRight size={14} className="shrink-0 text-[#524E6E]" aria-hidden="true" />
                    </div>
                    {imageItems.length > 1 && adFormat === "carousel" && (
                      <div className="flex items-center justify-center gap-1">
                        {imageItems.map((it, i) => (
                          <button
                            key={it.id}
                            type="button"
                            aria-label={`Slide ${i + 1}`}
                            onClick={() => setPreviewSlide(i)}
                            className={`h-1.5 w-1.5 cursor-pointer rounded-full transition-colors ${
                              i === safePreviewSlide ? "bg-[#6039F5]" : "bg-[#D5D0E6]"
                            }`}
                          />
                        ))}
                      </div>
                    )}
                    <p className="text-xs leading-relaxed text-[#16132B]">
                      <span className="font-semibold">
                        {activeIg?.name || activePage?.name || "brand"}
                      </span>{" "}
                      {displayedCaption}
                    </p>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-3 border-t border-[#E5E2F5] bg-[#FAF9FE] px-3.5 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-[11px] text-[#524E6E]">{activeCardLink}</p>
                      <p className="truncate text-xs font-semibold text-[#16132B]">
                        {activeCardHeadline}
                      </p>
                      {activeCardDescription && (
                        <p className="truncate text-[11px] text-[#524E6E]">
                          {activeCardDescription}
                        </p>
                      )}
                    </div>
                    <span className="shrink-0 rounded-lg border border-[#C6C0DE] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#16132B] whitespace-nowrap">
                      {CTA_LABELS[ctaType]}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Launch Summary */}
          <div className="rounded-xl border border-[#BBF7D0] bg-[#ECFDF3] p-4 text-xs text-[#166534]">
            <div className="flex items-center gap-1.5 font-semibold">
              <ShieldCheck size={15} aria-hidden="true" />
              <span>Created safely paused</span>
            </div>
            <p className="mt-1.5 leading-relaxed text-[#166534]/90">
              {summaryObjectiveLabel}
              <span aria-hidden="true"> · </span>
              {summaryDestinationLabel}
              <span aria-hidden="true"> · </span>
              {adFormat === "carousel"
                ? `Carousel (${imageItems.length})`
                : adFormat === "video"
                  ? "Video"
                  : "Single image"}
            </p>
            <p className="mt-1 leading-relaxed text-[#166534]/90 tabular-nums">
              {formatAdCurrencyMinor(
                majorBudgetToMinor(budgetAmountMajor, activeCurrency),
                activeCurrency,
              )}{" "}
              {budgetType} ({budgetStrategy === "campaign" ? "CBO" : "Ad Set"})
              <span aria-hidden="true"> · </span>
              {summaryPromotedObject}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
