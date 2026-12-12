export interface CompressedMediaResult {
  base64Data: string;
  mimeType: string;
  originalBytes: number;
  compressedBytes: number;
  width?: number;
  height?: number;
  durationSeconds?: number;
}

export function formatBytesLabel(bytes: number | undefined | null): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function computeScaledDimensions(
  width: number,
  height: number,
  maxDimension: number,
  makeEven = false,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    return { width: maxDimension, height: maxDimension };
  }
  const longest = Math.max(width, height);
  const scale = longest > maxDimension ? maxDimension / longest : 1;
  let w = Math.max(2, Math.round(width * scale));
  let h = Math.max(2, Math.round(height * scale));
  if (makeEven) {
    w = Math.max(2, w - (w % 2));
    h = Math.max(2, h - (h % 2));
  }
  return { width: w, height: h };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read compressed media."));
    reader.readAsDataURL(blob);
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Image compression failed."));
      },
      mimeType,
      quality,
    );
  });
}

function loadImageElement(file: File): Promise<{ img: HTMLImageElement; revoke: () => void }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, revoke: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode selected image."));
    };
    img.src = url;
  });
}

function pickPreferredImageMime(canvas: HTMLCanvasElement): "image/webp" | "image/jpeg" {
  try {
    const probe = canvas.toDataURL("image/webp", 0.8);
    if (probe.startsWith("data:image/webp")) return "image/webp";
  } catch {
    // Fallback to JPEG
  }
  return "image/jpeg";
}

/**
 * Compresses a product photo to crisp KB size (target <= 160 KB) using
 * high-quality Lanczos-like bicubic canvas downscaling + WebP/JPEG tuning.
 */
export async function compressProductPhoto(file: File): Promise<CompressedMediaResult> {
  // Keep small animated GIFs untouched if already lightweight
  if (file.type === "image/gif" && file.size <= 220 * 1024) {
    const base64Data = await blobToDataUrl(file);
    return {
      base64Data,
      mimeType: "image/gif",
      originalBytes: file.size,
      compressedBytes: file.size,
    };
  }

  const { img, revoke } = await loadImageElement(file);
  try {
    const natW = img.naturalWidth || img.width || 1200;
    const natH = img.naturalHeight || img.height || 1200;
    const canvas = document.createElement("canvas");
    const targetMime = pickPreferredImageMime(canvas);

    const TARGET_KB_BYTES = 160 * 1024;
    const passes: Array<{ maxDim: number; quality: number }> = [
      { maxDim: 1200, quality: 0.86 },
      { maxDim: 1200, quality: 0.78 },
      { maxDim: 1200, quality: 0.7 },
      { maxDim: 960, quality: 0.74 },
      { maxDim: 840, quality: 0.68 },
    ];

    let bestBlob: Blob | null = null;
    let bestWidth = natW;
    let bestHeight = natH;

    for (const pass of passes) {
      const dims = computeScaledDimensions(natW, natH, pass.maxDim);
      canvas.width = dims.width;
      canvas.height = dims.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context unavailable.");

      if (targetMime === "image/jpeg") {
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, dims.width, dims.height);
      } else {
        ctx.clearRect(0, 0, dims.width, dims.height);
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, dims.width, dims.height);

      const blob = await canvasToBlob(canvas, targetMime, pass.quality);
      if (!bestBlob || blob.size < bestBlob.size) {
        bestBlob = blob;
        bestWidth = dims.width;
        bestHeight = dims.height;
      }
      if (blob.size <= TARGET_KB_BYTES) {
        bestBlob = blob;
        bestWidth = dims.width;
        bestHeight = dims.height;
        break;
      }
    }

    if (!bestBlob) throw new Error("Could not compress photo.");

    // If an already-tiny supported photo was smaller than re-encoding, keep it
    const passthroughMime = file.type.toLowerCase();
    if (
      file.size <= 90 * 1024 &&
      file.size < bestBlob.size &&
      (passthroughMime === "image/jpeg" ||
        passthroughMime === "image/jpg" ||
        passthroughMime === "image/png" ||
        passthroughMime === "image/webp")
    ) {
      const base64Data = await blobToDataUrl(file);
      return {
        base64Data,
        mimeType: passthroughMime === "image/jpg" ? "image/jpeg" : passthroughMime,
        originalBytes: file.size,
        compressedBytes: file.size,
        width: natW,
        height: natH,
      };
    }

    const base64Data = await blobToDataUrl(bestBlob);
    return {
      base64Data,
      mimeType: bestBlob.type || targetMime,
      originalBytes: file.size,
      compressedBytes: bestBlob.size,
      width: bestWidth,
      height: bestHeight,
    };
  } finally {
    revoke();
  }
}

/**
 * Compresses social post photos cleanly into crisp high-detail JPEG (up to 1600px,
 * targeting ~220-340 KB) so fine textures stay sharp across Facebook, Instagram,
 * and TikTok feeds while dramatically reducing upload and storage size.
 */
export async function compressSocialPhoto(file: File): Promise<CompressedMediaResult> {
  if (file.type === "image/gif" && file.size <= 450 * 1024) {
    const base64Data = await blobToDataUrl(file);
    return {
      base64Data,
      mimeType: "image/gif",
      originalBytes: file.size,
      compressedBytes: file.size,
    };
  }

  const { img, revoke } = await loadImageElement(file);
  try {
    const natW = img.naturalWidth || img.width || 1600;
    const natH = img.naturalHeight || img.height || 1600;
    const canvas = document.createElement("canvas");
    // JPEG guarantees 100% acceptance across Instagram Graph API, Facebook Photos, and TikTok Business
    const targetMime = "image/jpeg";
    const TARGET_BYTES = 320 * 1024;
    const passes: Array<{ maxDim: number; quality: number }> = [
      { maxDim: 1600, quality: 0.91 },
      { maxDim: 1600, quality: 0.86 },
      { maxDim: 1440, quality: 0.85 },
      { maxDim: 1280, quality: 0.82 },
      { maxDim: 1080, quality: 0.8 },
    ];

    let bestBlob: Blob | null = null;
    let bestWidth = natW;
    let bestHeight = natH;

    for (const pass of passes) {
      const dims = computeScaledDimensions(natW, natH, pass.maxDim);
      canvas.width = dims.width;
      canvas.height = dims.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context unavailable.");

      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, dims.width, dims.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, dims.width, dims.height);

      const blob = await canvasToBlob(canvas, targetMime, pass.quality);
      if (!bestBlob || blob.size < bestBlob.size) {
        bestBlob = blob;
        bestWidth = dims.width;
        bestHeight = dims.height;
      }
      if (blob.size <= TARGET_BYTES) {
        bestBlob = blob;
        bestWidth = dims.width;
        bestHeight = dims.height;
        break;
      }
    }

    if (!bestBlob) throw new Error("Could not compress image.");

    const passthroughMime = file.type.toLowerCase();
    if (
      file.size <= 220 * 1024 &&
      file.size <= bestBlob.size &&
      (passthroughMime === "image/jpeg" || passthroughMime === "image/jpg")
    ) {
      const base64Data = await blobToDataUrl(file);
      return {
        base64Data,
        mimeType: passthroughMime === "image/jpg" ? "image/jpeg" : passthroughMime,
        originalBytes: file.size,
        compressedBytes: file.size,
        width: natW,
        height: natH,
      };
    }

    const base64Data = await blobToDataUrl(bestBlob);
    return {
      base64Data,
      mimeType: targetMime,
      originalBytes: file.size,
      compressedBytes: bestBlob.size,
      width: bestWidth,
      height: bestHeight,
    };
  } finally {
    revoke();
  }
}

function pickSupportedVideoMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8,opus",
    "video/webm;codecs=vp8",
    "video/mp4",
    "video/webm",
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "";
}

/**
 * Compresses product demo videos in-browser to lightweight KB size (~250 KB - 850 KB)
 * at up to 720p crisp resolution so product pages and modals load rapidly.
 */
export async function compressProductVideo(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<CompressedMediaResult> {
  // Fast path if already ultra-compact (<= 450 KB) and browser-friendly format
  if (file.size <= 450 * 1024 && (file.type === "video/mp4" || file.type === "video/webm")) {
    onProgress?.(100);
    const base64Data = await blobToDataUrl(file);
    return {
      base64Data,
      mimeType: file.type,
      originalBytes: file.size,
      compressedBytes: file.size,
    };
  }

  const mimeType = pickSupportedVideoMime();
  if (!mimeType) {
    if (file.size <= 18 * 1024 * 1024) {
      onProgress?.(100);
      const base64Data = await blobToDataUrl(file);
      return {
        base64Data,
        mimeType: file.type || "video/mp4",
        originalBytes: file.size,
        compressedBytes: file.size,
      };
    }
    throw new Error("Video exceeds 18 MB and browser video compression is unavailable.");
  }

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = objectUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onErr = () => {
        cleanup();
        reject(new Error("Could not load selected video for compression."));
      };
      const cleanup = () => {
        video.removeEventListener("loadedmetadata", onLoaded);
        video.removeEventListener("error", onErr);
      };
      video.addEventListener("loadedmetadata", onLoaded);
      video.addEventListener("error", onErr);
    });

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
    const maxClipSeconds = Math.min(duration, 45);
    const dims = computeScaledDimensions(
      video.videoWidth || 720,
      video.videoHeight || 720,
      720,
      true,
    );

    const canvas = document.createElement("canvas");
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof canvas.captureStream !== "function") {
      throw new Error("Canvas video capture is unavailable in this browser.");
    }

    // Target ~750 KB total budget (yielding crisp ~280-650 kbps video depending on duration)
    const targetBits = 750 * 1024 * 8;
    const videoBitsPerSecond = Math.min(
      650_000,
      Math.max(220_000, Math.round(targetBits / Math.max(2, maxClipSeconds))),
    );

    const stream = canvas.captureStream(24);
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond,
    });

    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const recordedBlob = await new Promise<Blob>((resolve, reject) => {
      let rafId = 0;
      let stopped = false;

      const finishRecording = () => {
        if (stopped) return;
        stopped = true;
        cancelAnimationFrame(rafId);
        video.pause();
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
      };

      const safetyTimer = window.setTimeout(
        finishRecording,
        Math.ceil((maxClipSeconds + 6) * 1000),
      );

      recorder.onstop = () => {
        window.clearTimeout(safetyTimer);
        cancelAnimationFrame(rafId);
        const cleanMime = mimeType.split(";")[0] || "video/webm";
        resolve(new Blob(chunks, { type: cleanMime }));
      };

      recorder.onerror = () => {
        window.clearTimeout(safetyTimer);
        cancelAnimationFrame(rafId);
        reject(new Error("Video compression failed."));
      };

      const drawFrame = () => {
        if (stopped) return;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(video, 0, 0, dims.width, dims.height);

        const pct = Math.min(99, Math.round((video.currentTime / maxClipSeconds) * 100));
        onProgress?.(pct);

        if (video.ended || video.currentTime >= maxClipSeconds) {
          finishRecording();
          return;
        }
        rafId = requestAnimationFrame(drawFrame);
      };

      video.onended = finishRecording;
      recorder.start(250);
      video
        .play()
        .then(() => {
          rafId = requestAnimationFrame(drawFrame);
        })
        .catch((err) => {
          window.clearTimeout(safetyTimer);
          cancelAnimationFrame(rafId);
          reject(err instanceof Error ? err : new Error("Could not play video for compression."));
        });
    });

    onProgress?.(100);

    // Keep whichever is smaller between original and compressed
    const useOriginal = file.size < recordedBlob.size && file.size <= 1024 * 1024;
    const finalBlob = useOriginal ? file : recordedBlob;
    const finalMime = useOriginal
      ? file.type || "video/mp4"
      : (recordedBlob.type || "video/webm").split(";")[0] || "video/webm";

    const base64Data = await blobToDataUrl(finalBlob);
    return {
      base64Data,
      mimeType: finalMime,
      originalBytes: file.size,
      compressedBytes: finalBlob.size,
      width: dims.width,
      height: dims.height,
      durationSeconds: Math.round(maxClipSeconds),
    };
  } finally {
    video.src = "";
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Prepares social post videos without re-encoding standard MP4/MOV files into
 * muted WebM — Instagram Reels, Facebook, and TikTok require MP4/MOV with intact audio.
 */
export async function compressSocialVideo(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<CompressedMediaResult> {
  const MAX_SOCIAL_VIDEO_BYTES = 18 * 1024 * 1024;
  const mime = (file.type || "").toLowerCase();
  if (mime === "video/mp4" || mime === "video/quicktime" || mime === "video/x-m4v") {
    if (file.size > MAX_SOCIAL_VIDEO_BYTES) {
      throw new Error(
        "Video exceeds 18 MB upload limit for social publishing. Trim or export an MP4 under 18 MB.",
      );
    }
    onProgress?.(100);
    const base64Data = await blobToDataUrl(file);
    return {
      base64Data,
      mimeType: mime === "video/x-m4v" ? "video/mp4" : mime,
      originalBytes: file.size,
      compressedBytes: file.size,
    };
  }
  return compressProductVideo(file, onProgress);
}
