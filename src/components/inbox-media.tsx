import { useEffect, useRef, useState } from "react";
import { ImageOff, Pause, Play, Volume2 } from "lucide-react";
import { fetchAuthenticatedMediaBlobUrl } from "@/lib/storefront-sync";

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function AuthenticatedImage({
  url,
  alt,
  isSeller = false,
  className,
  onZoom,
}: {
  url: string;
  alt: string;
  isSeller?: boolean;
  className?: string;
  onZoom?: (resolvedUrl: string) => void;
}) {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrlToRevoke: string | null = null;
    setFailed(false);

    fetchAuthenticatedMediaBlobUrl(url)
      .then((res) => {
        if (!active) {
          if (res?.startsWith("blob:")) URL.revokeObjectURL(res);
          return;
        }
        if (!res) {
          setFailed(true);
          return;
        }
        if (res.startsWith("blob:")) objectUrlToRevoke = res;
        setResolvedUrl(res);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrlToRevoke) URL.revokeObjectURL(objectUrlToRevoke);
    };
  }, [url]);

  if (failed) {
    return (
      <div
        className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
          isSeller
            ? "border-white/25 bg-white/10 text-white"
            : "border-[#E5E2F5] bg-white text-[#524E6E]"
        }`}
      >
        <ImageOff size={15} aria-hidden="true" />
        <span>{alt || "Image unavailable"}</span>
      </div>
    );
  }

  if (!resolvedUrl) {
    return (
      <div
        className={className || "h-36 w-52 animate-pulse rounded-lg bg-black/10"}
        aria-label="Loading image"
      />
    );
  }

  if (!onZoom) {
    return (
      <img
        src={resolvedUrl}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={className || "max-h-60 w-auto max-w-full object-cover"}
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => onZoom(resolvedUrl)}
      className="block overflow-hidden rounded-lg border border-black/10 focus:outline-none focus:ring-2 focus:ring-[#6039F5]"
    >
      <img
        src={resolvedUrl}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={className || "max-h-60 w-auto max-w-full object-cover"}
      />
    </button>
  );
}

export function VoiceNotePlayer({
  url,
  label,
  isSeller,
}: {
  url: string;
  label: string;
  isSeller: boolean;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    let active = true;
    let objectUrlToRevoke: string | null = null;
    setFailed(false);
    setPlaying(false);
    setCurrentTime(0);

    fetchAuthenticatedMediaBlobUrl(url)
      .then((res) => {
        if (!active) {
          if (res?.startsWith("blob:")) URL.revokeObjectURL(res);
          return;
        }
        if (!res) {
          setFailed(true);
          return;
        }
        if (res.startsWith("blob:")) objectUrlToRevoke = res;
        setResolvedUrl(res);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrlToRevoke) URL.revokeObjectURL(objectUrlToRevoke);
    };
  }, [url]);

  function togglePlay() {
    const el = audioRef.current;
    if (!el || !resolvedUrl) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      el.play()
        .then(() => setPlaying(true))
        .catch(() => setFailed(true));
    }
  }

  if (failed) {
    return (
      <div
        className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
          isSeller
            ? "border-white/25 bg-white/10 text-white"
            : "border-[#E5E2F5] bg-white text-[#524E6E]"
        }`}
      >
        <Volume2 size={15} aria-hidden="true" />
        <span>{label || "Voice note (format unsupported in browser)"}</span>
      </div>
    );
  }

  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div
      className={`flex items-center gap-3 rounded-xl px-3 py-2.5 min-w-[210px] sm:min-w-[240px] ${
        isSeller ? "bg-white/15 text-white" : "bg-white border border-[#E5E2F5] text-[#16132B]"
      }`}
    >
      <button
        type="button"
        disabled={!resolvedUrl}
        onClick={togglePlay}
        aria-label={playing ? "Pause voice note" : "Play voice note"}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
          isSeller
            ? "bg-white text-[#16132B] hover:bg-white/90"
            : "bg-[#6039F5] text-white hover:bg-[#4C26DC]"
        }`}
      >
        {playing ? <Pause size={15} /> : <Play size={15} className="ml-0.5" />}
      </button>

      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2 text-[11px] opacity-85">
          <span className="truncate font-medium">{label || "Voice note"}</span>
          <span className="font-mono tabular-nums shrink-0">
            {playing || currentTime > 0
              ? `${formatDuration(currentTime)} / ${formatDuration(duration)}`
              : formatDuration(duration)}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={duration || 1}
          step={0.1}
          value={currentTime}
          aria-label="Seek voice note"
          onChange={(e) => {
            const val = Number(e.target.value);
            setCurrentTime(val);
            if (audioRef.current) audioRef.current.currentTime = val;
          }}
          style={{
            backgroundSize: `${pct}% 100%`,
          }}
          className={`mt-1.5 h-1.5 w-full cursor-pointer ${
            isSeller ? "accent-[#D8FA78]" : "accent-[#6039F5]"
          }`}
        />
      </div>

      {resolvedUrl && (
        <audio
          ref={audioRef}
          src={resolvedUrl}
          preload="metadata"
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onEnded={() => {
            setPlaying(false);
            setCurrentTime(0);
          }}
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}
