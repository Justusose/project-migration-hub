import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { isSafeHttpOrLocalUrl } from "@/lib/storefront-types";

export interface ResilientImageProps {
  src?: string | null | undefined;
  alt: string;
  className?: string | undefined;
  style?: CSSProperties | undefined;
  loading?: "eager" | "lazy" | undefined;
  decoding?: "async" | "sync" | "auto" | undefined;
  referrerPolicy?: React.HTMLAttributeReferrerPolicy | undefined;
  allowDataUrl?: boolean | undefined;
  fallback: ReactNode;
  onLoadFailure?: (() => void) | undefined;
}

function appendRetryParam(rawUrl: string, attempt: number): string {
  const sep = rawUrl.includes("?") ? "&" : "?";
  return `${rawUrl}${sep}retry=${attempt}`;
}

function isRetryableInternalMediaUrl(url: string): boolean {
  return (
    url.startsWith("/api/catalog/media/") ||
    url.startsWith("/api/inbox/media/") ||
    url.startsWith("/api/storefront/") ||
    url.startsWith("/api/documents/")
  );
}

export function ResilientImage({
  src,
  alt,
  className,
  style,
  loading,
  decoding = "async",
  referrerPolicy = "no-referrer",
  allowDataUrl = false,
  fallback,
  onLoadFailure,
}: ResilientImageProps) {
  const cleanSrc = typeof src === "string" ? src.trim() : "";
  const isAllowed =
    Boolean(cleanSrc) &&
    (isSafeHttpOrLocalUrl(cleanSrc) ||
      (allowDataUrl && /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,/i.test(cleanSrc)));

  const [retryCount, setRetryCount] = useState(0);
  const [failed, setFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setRetryCount(0);
    setFailed(false);
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [cleanSrc]);

  const handleFailure = () => {
    if (isRetryableInternalMediaUrl(cleanSrc) && retryCount < 1) {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setRetryCount((c) => c + 1);
      }, 250);
      return;
    }
    setFailed(true);
    onLoadFailure?.();
  };

  useEffect(() => {
    if (!isAllowed || failed) return;
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth === 0) {
      handleFailure();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAllowed, failed, retryCount, cleanSrc]);

  if (!isAllowed || failed) {
    return <>{fallback}</>;
  }

  const effectiveSrc = retryCount > 0 ? appendRetryParam(cleanSrc, retryCount) : cleanSrc;

  return (
    <img
      ref={imgRef}
      src={effectiveSrc}
      alt={alt}
      className={className}
      style={style}
      loading={loading}
      decoding={decoding}
      referrerPolicy={referrerPolicy}
      onError={handleFailure}
    />
  );
}
