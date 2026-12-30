import { readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const devPagesRoot = resolve(import.meta.dirname, "dev-pages");
const devPageContentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

function tracerDevPages() {
  return {
    name: "tracer-dev-pages",
    apply: "serve" as const,
    configureServer(server: import("vite").ViteDevServer) {
      server.middlewares.use((request, response, next) => {
        let pathname: string;
        try {
          pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
        } catch {
          next();
          return;
        }

        if (/^\/ar(?:\/index\.html|\/)?$/.test(pathname)) {
          const { search } = new URL(request.url ?? "/", "http://localhost");
          response.writeHead(308, { Location: "/compare/" + search }).end();
          return;
        }
        // Public directory index files need explicit paths in Vite development.
        if (/^\/compare\/?$/.test(pathname)) {
          const { search } = new URL(request.url ?? "/", "http://localhost");
          request.url = "/compare/index.html" + search;
          next();
          return;
        }
        let relativePath: string | null = null;
        if (pathname === "/extension-states" || pathname === "/extension-states/") {
          relativePath = "extension-states/index.html";
        } else if (pathname.startsWith("/extension-states/")) {
          relativePath = pathname.slice(1);
        } else if (/^\/tracer-demo-order(?:-[a-z0-9-]+)?\.html$/i.test(pathname)) {
          relativePath = pathname.slice(1);
        } else if (pathname === "/tracer-price-drop-demo.html" || pathname === "/tracer-price-drop-backpack.svg") {
          relativePath = pathname.slice(1);
        }

        if (!relativePath) {
          next();
          return;
        }
        const filePath = resolve(devPagesRoot, relativePath);
        if (!filePath.startsWith(`${devPagesRoot}${sep}`)) {
          next();
          return;
        }
        try {
          const body = readFileSync(filePath);
          response.statusCode = 200;
          response.setHeader("Content-Type", devPageContentTypes[extname(filePath)] ?? "application/octet-stream");
          response.setHeader("Cache-Control", "no-store");
          response.end(body);
        } catch {
          next();
        }
      });
    },
  };
}

function tracerMarketingPages(): Plugin {
  let moduleId: string;
  return {
    name: "tracer-marketing-pages",
    apply: "build" as const,
    buildStart() {
      moduleId = this.emitFile({ type: "chunk", id: resolve(import.meta.dirname, "src/guide.ts") });
    },
    generateBundle() {
      // Keep the extension's dev fixtures out of production while publishing
      // only these reviewed, crawlable marketing files.
      const publicRoot = resolve(import.meta.dirname, "public");
      const guideScript = "/" + this.getFileName(moduleId);
      for (const path of [
        "guides/save-products-from-different-shops.html",
        "guides/carted-alternative-chrome.html",
        "guides/google-universal-cart-uk.html",
        "guides/compare-headphone-prices.html",
        "compare/index.html",
        "guides/compare.css",
        "guides/guide.css",
        "assets/landing-b/Montserrat.ttf",
        "assets/landing-b/OFL.txt",
        "guides/tracer-wordmark.webp",
        "guides/tracer-serif.woff2",
        "guides/tracer-sky.webp",
        "guides/favicon.png",
        "robots.txt",
        "sitemap.xml",
      ]) {
        const file = readFileSync(resolve(publicRoot, path));
        const source = path.endsWith(".html")
          ? file.toString("utf8").replace("/src/guide.ts", guideScript)
          : file;
        this.emitFile({ type: "asset", fileName: path, source });
      }
    },
  };
}

export default defineConfig({
  plugins: [tracerDevPages(), tracerMarketingPages(), react()],
  build: {
    // Runtime assets are imported from src; keep dev fixtures in public for Vite serve only.
    copyPublicDir: false,
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4000",
        changeOrigin: true,
      },
    },
  },
});
