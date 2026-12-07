// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// Never set ssr.external or resolve.external: the Worker has no runtime module resolution, so
// the build fails. Never add compression (compressPublicAssets, vite-plugin-compression):
// hosting already compresses at the edge.
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import type { ConfigEnv, Plugin, PluginOption, UserConfig } from "vite";

const isLovableSandbox =
  process.env["LOVABLE_SANDBOX"] === "1" || Boolean(process.env["DEV_SERVER__PROJECT_PATH"]);
const disableHmr = process.env["DISABLE_HMR"] === "true";

function stripPluginByName(
  plugins: PluginOption[] | undefined,
  targetName: string,
): PluginOption[] {
  if (!plugins) return [];
  return plugins.flatMap((entry): PluginOption[] => {
    if (Array.isArray(entry)) return [stripPluginByName(entry, targetName)];
    if (entry && typeof entry === "object" && "name" in entry && entry.name === targetName) {
      return [];
    }
    return [entry];
  });
}

function devSsrWarmupPlugin(): Plugin {
  return {
    name: "selliboo:dev-ssr-warmup",
    apply: "serve",
    configureServer(server) {
      server.httpServer?.once("listening", () => {
        const addr = server.httpServer?.address();
        const port = typeof addr === "object" && addr ? addr.port : 3000;
        setImmediate(() => {
          void fetch(`http://127.0.0.1:${port}/`, {
            headers: { "x-warmup": "1" },
          })
            .then((res) => res.arrayBuffer())
            .catch(() => undefined);
        });
      });
    },
  };
}

const baseConfig = defineConfig({
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
  nitro: {
    // Vercel sets VERCEL=1 during its builds; emit the Vercel Build Output API
    // bundle (.vercel/output) there, keep the node-server preset everywhere else.
    preset: process.env["VERCEL"] ? "vercel" : "node-server",
  },
  plugins: isLovableSandbox ? [] : [devSsrWarmupPlugin()],
  vite: {
    optimizeDeps: {
      include: ["@tanstack/react-router", "@supabase/supabase-js", "sonner", "lucide-react"],
    },
    server: {
      host: "0.0.0.0",
      port: 3000,
      allowedHosts: true,
      ...(disableHmr ? { hmr: false } : {}),
      watch: {
        ignored: ["**/.data/**", "**/docs/**", "**/src/test/**", "**/supabase/**"],
      },
    },
  },
});

export default async function viteConfig(env: ConfigEnv): Promise<UserConfig> {
  const resolved = await baseConfig(env);
  // Outside Lovable's visual editor when HMR is disabled, skip per-JSX Babel source tagging
  // so dev server boot and initial SSR rendering stay well within startup health-check timeouts.
  if (env.command === "serve" && disableHmr && !isLovableSandbox && resolved.plugins) {
    resolved.plugins = stripPluginByName(resolved.plugins, "@tanstack/devtools:inject-source");
  }
  return resolved;
}
