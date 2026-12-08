import { fileURLToPath } from "node:url";
import path from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { configDefaults, defineConfig } from "vitest/config";
import { createAppUpdateHandler } from "./server/app-update";
import { createLocalMaterialsMiddleware, diagnostics, deviceDiagnostics } from "./server/local-materials";
import { createWorkspaceCatalog } from "./server/workspace-catalog";
import { createWorkspaceDispatcher } from "./server/workspace-dispatch";

function localMaterialsPlugin(): Plugin {
  const middleware = createLocalMaterialsMiddleware();
  const root = path.resolve(process.env.RECEIPT_DATA_ROOT || process.cwd());
  const workspaceCatalog = createWorkspaceCatalog(root, undefined, undefined, undefined, (event, status) => deviceDiagnostics.record({ level: status >= 500 ? "error" : status >= 400 ? "warn" : "info", scope: "workspace", event, status }));
  const workspaceDispatch = createWorkspaceDispatcher(root);
  const catalogRoute = (request: Parameters<typeof middleware>[0], response: Parameters<typeof middleware>[1], next: Parameters<typeof middleware>[2]) => {
    if (new URL(request.url ?? "/", "http://localhost").pathname !== "/api/workspaces") { next(); return; }
    return workspaceCatalog(request, response);
  };
  const update = createAppUpdateHandler({}, (event) => deviceDiagnostics.record({ level: event === "check-failed" ? "error" : "info", scope: "update", event }));
  const trackedUpdate: typeof update = (request, response) =>
    deviceDiagnostics.track(request, response, "/api/app-update", () => update(request, response));
  return {
    name: "local-materials",
    configureServer(server) {
      server.httpServer?.once("close", () => { void Promise.allSettled([diagnostics.flush(), deviceDiagnostics.flush(), middleware.flushLogs(), workspaceDispatch.flushLogs()]); });
      server.middlewares.use("/api/app-update", trackedUpdate);
      server.middlewares.use(catalogRoute);
      server.middlewares.use(workspaceDispatch);
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use("/api/app-update", trackedUpdate);
      server.middlewares.use(catalogRoute);
      server.middlewares.use(workspaceDispatch);
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig(({ mode }) => ({
  resolve: {
    alias: mode === "portable" ? [{
      find: "./legacy-data",
      replacement: fileURLToPath(new URL("./src/portable-data.ts", import.meta.url)),
    }] : [],
  },
  plugins: [react(), localMaterialsPlugin()],
  test: { exclude: [...configDefaults.exclude, "**/guanzizai-receipt-dev/**", "tmp/**"] },
  server: {
    host: "127.0.0.1",
    port: 8030,
    // 数据/材料目录不入模块图，watch 事件只会空耗——降噪
    watch: {
      ignored: ["**/data/**", "**/01_报销材料/**", "**/.guanzizai/**", "**/elab_research/**", "**/Downloads/**", "**/guanzizai-receipt-dev/**"],
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 8030,
  },
}));
