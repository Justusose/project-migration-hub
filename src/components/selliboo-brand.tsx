import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import masterColourLogo from "@/assets/images/Selliboo_Master_Colour_2400px.png";
import reverseLogo from "@/assets/images/Selliboo_Primary_Reverse_2400px.png";
import symbolColour from "@/assets/images/Selliboo_Symbol_Colour_1200px.png";
import symbolReverse from "@/assets/images/Selliboo_Symbol_Reverse_1200px.png";

export function DoubleOSvg({
  variant = "colour",
  className = "h-6 w-auto",
}: {
  variant?: "colour" | "reverse";
  className?: string;
}) {
  const leftFill = variant === "reverse" ? "#F7F6FC" : "#6039F5";
  return (
    <svg viewBox="772 60 384 238" className={className} aria-hidden="true" fill="none">
      <path
        fill="#D8FA78"
        d="M 968 113 C 987 92 1011 80 1038 80 C 1093 80 1136 124 1136 179 C 1136 234 1093 278 1038 278 C 1010 278 984 266 965 245 C 981 229 992 204 992 179 C 992 204 1013 224 1038 224 C 1063 224 1083 204 1083 179 C 1083 154 1063 134 1038 134 C 1023 134 1009 141 1000 151 C 976 148 951 165 938 185 C 940 157 951 132 968 113 Z"
      />
      <path
        fill={leftFill}
        d="M 892 80 C 922 80 948 92 968 113 C 951 132 940 157 938 185 C 938 156 917 134 892 134 C 867 134 847 154 847 179 C 847 204 867 224 892 224 C 914 224 929 209 938 185 C 951 165 976 148 1000 151 C 994 159 992 169 992 179 C 992 204 981 229 965 245 C 946 266 921 278 892 278 C 837 278 792 234 792 179 C 792 124 837 80 892 80 Z"
      />
    </svg>
  );
}

export function SellibooLogo({
  light = false,
  className = "h-7 w-auto",
}: {
  light?: boolean;
  className?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  if (imgFailed) {
    return (
      <span
        className={`inline-flex items-center gap-2 font-sans text-2xl font-bold tracking-tight ${
          light ? "text-[#F7F6FC]" : "text-[#16132B]"
        }`}
      >
        <DoubleOSvg variant={light ? "reverse" : "colour"} className="h-5 w-auto" />
        <span>selliboo</span>
      </span>
    );
  }

  return (
    <img
      src={light ? reverseLogo : masterColourLogo}
      alt="selliboo"
      className={`${className} shrink-0 select-none object-contain`}
      referrerPolicy="no-referrer"
      onError={() => setImgFailed(true)}
    />
  );
}

export function SellibooSymbol({
  light = false,
  className = "h-8 w-auto",
}: {
  light?: boolean;
  className?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  if (imgFailed) {
    return <DoubleOSvg variant={light ? "reverse" : "colour"} className={className} />;
  }

  return (
    <img
      src={light ? symbolReverse : symbolColour}
      alt="selliboo Double O symbol"
      className={`${className} shrink-0 select-none object-contain`}
      referrerPolicy="no-referrer"
      onError={() => setImgFailed(true)}
    />
  );
}

export function Tilt3DStage({
  children,
  className = "",
  bodyClassName = "",
  maxTilt = 8,
  glare = true,
}: {
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  maxTilt?: number;
  glare?: boolean;
}) {
  const stageRef = useRef<HTMLDivElement>(null);

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    if (e.pointerType === "touch") return;
    const node = stageRef.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const px = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const py = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    const rx = ((0.5 - py) * 2 * maxTilt).toFixed(2);
    const ry = ((px - 0.5) * 2 * maxTilt).toFixed(2);

    node.style.setProperty("--tilt-rx", `${rx}deg`);
    node.style.setProperty("--tilt-ry", `${ry}deg`);
    node.style.setProperty("--glare-x", `${(px * 100).toFixed(1)}%`);
    node.style.setProperty("--glare-y", `${(py * 100).toFixed(1)}%`);
    node.style.setProperty("--glare-o", "1");
  }

  function handlePointerLeave() {
    const node = stageRef.current;
    if (!node) return;
    node.style.setProperty("--tilt-rx", "0deg");
    node.style.setProperty("--tilt-ry", "0deg");
    node.style.setProperty("--glare-o", "0");
  }

  return (
    <div
      ref={stageRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={`selliboo-tilt-stage ${className}`}
    >
      <div className={`selliboo-tilt-body relative ${bodyClassName}`}>
        {children}
        {glare && (
          <div
            aria-hidden="true"
            className="selliboo-glare pointer-events-none absolute inset-0 rounded-[inherit]"
          />
        )}
      </div>
    </div>
  );
}
