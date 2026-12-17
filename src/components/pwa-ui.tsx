import { useState } from "react";
import { Download, PlusSquare, Share, Smartphone, WifiOff, X } from "lucide-react";
import { useOnlineStatus, usePWAInstall } from "@/hooks/use-pwa";

export function IOSInstallGuideModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ios-install-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#16132B]/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-t-3xl border border-[#E5E2F5] bg-white p-6 text-[#16132B] shadow-2xl sm:rounded-2xl"
        style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-4 h-1.5 w-10 rounded-full bg-[#E5E2F5] sm:hidden" aria-hidden="true" />
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/pwa-192x192.png"
              alt="selliboo app icon"
              className="h-12 w-12 shrink-0 rounded-xl shadow-sm"
            />
            <div>
              <h3 id="ios-install-title" className="text-lg font-bold tracking-tight text-[#16132B]">
                Install selliboo on iPhone
              </h3>
              <p className="text-xs text-[#524E6E]">Opens full-screen like a mobile app</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close instructions"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <ol className="mt-5 space-y-3 text-sm text-[#16132B]">
          <li className="flex items-start gap-3 rounded-xl border border-[#ECE9F8] bg-[#F7F6FC] p-3.5">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#6039F5] text-xs font-bold text-white tabular-nums">
              1
            </span>
            <div className="min-w-0">
              <p className="font-semibold">Tap the Share icon in Safari</p>
              <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[#524E6E]">
                <span>Look for</span>
                <Share className="h-3.5 w-3.5 text-[#6039F5]" aria-hidden="true" />
                <span>at the bottom or top bar.</span>
              </p>
            </div>
          </li>

          <li className="flex items-start gap-3 rounded-xl border border-[#ECE9F8] bg-[#F7F6FC] p-3.5">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#6039F5] text-xs font-bold text-white tabular-nums">
              2
            </span>
            <div className="min-w-0">
              <p className="font-semibold">Tap &ldquo;Add to Home Screen&rdquo;</p>
              <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[#524E6E]">
                <span>Scroll down and select</span>
                <PlusSquare className="h-3.5 w-3.5 text-[#6039F5]" aria-hidden="true" />
                <span>then tap Add.</span>
              </p>
            </div>
          </li>
        </ol>

        <button
          type="button"
          onClick={onClose}
          className="mt-5 inline-flex min-h-[46px] w-full items-center justify-center rounded-xl bg-[#6039F5] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#4C26DC]"
        >
          Got it
        </button>
      </div>
    </div>
  );
}

export function PWAInstallButton({
  variant = "primary",
  className = "",
  label = "Install app",
}: {
  variant?: "primary" | "ghost" | "dark";
  className?: string;
  label?: string;
}) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled || (!isInstallable && !isIOS)) {
    return null;
  }

  const baseStyles =
    variant === "dark"
      ? "bg-[#D8FA78] text-[#16132B] hover:bg-[#ccf55c]"
      : variant === "ghost"
        ? "border border-[#C6C0DE] bg-white text-[#16132B] hover:bg-[#F7F6FC]"
        : "bg-[#6039F5] text-white hover:bg-[#4C26DC]";

  const handleClick = () => {
    if (isInstallable) {
      void install();
      return;
    }
    if (isIOS) {
      setShowIOSGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-xl px-4 text-sm font-semibold transition-colors ${baseStyles} ${className}`}
      >
        <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{isIOS && !isInstallable ? "Add to Home Screen" : label}</span>
      </button>

      <IOSInstallGuideModal open={showIOSGuide} onClose={() => setShowIOSGuide(false)} />
    </>
  );
}

export function PWAInlineInstallCard({ compact = false }: { compact?: boolean }) {
  const { isInstallable, isInstalled, isIOS, dismissed, install, dismissPrompt } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled || dismissed || (!isInstallable && !isIOS)) {
    return null;
  }

  return (
    <>
      <div
        className={`flex items-center justify-between gap-3 rounded-2xl border border-[#DFD8FC] bg-white p-3.5 text-[#16132B] shadow-xs ${
          compact ? "" : "mt-5"
        }`}
      >
        <div className="flex min-w-0 items-center gap-3">
          <img
            src="/pwa-192x192.png"
            alt="selliboo"
            className="h-10 w-10 shrink-0 rounded-xl"
          />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-[#16132B]">
              Install selliboo mobile app
            </p>
            <p className="truncate text-xs text-[#524E6E]">
              Instant home screen access to chats &amp; orders
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              if (isInstallable) {
                void install();
              } else {
                setShowIOSGuide(true);
              }
            }}
            className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#6039F5] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#4C26DC]"
          >
            <Smartphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{isInstallable ? "Install" : "How"}</span>
          </button>
          <button
            type="button"
            onClick={dismissPrompt}
            aria-label="Dismiss install suggestion"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <IOSInstallGuideModal open={showIOSGuide} onClose={() => setShowIOSGuide(false)} />
    </>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-xl border border-[#FDE68A] bg-[#16132B] px-4 py-2 text-xs font-semibold text-[#F7F6FC] shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0 text-[#D8FA78]" aria-hidden="true" />
      <span>Offline mode — reconnect to sync live updates</span>
    </div>
  );
}
