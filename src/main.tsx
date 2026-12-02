import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installFetchTracing } from "./console-log";
import { currentWorkspaceId, installWorkspaceFetch, resolveWorkspaceIdentity } from "./workspace-client";
import "./styles.css";

async function start() {
  const root = createRoot(document.getElementById("root")!);
  try {
    await resolveWorkspaceIdentity();
    installWorkspaceFetch();
    installFetchTracing();
    const [{ default: App }, { FirstRun }, { ErrorBoundary }, { WorkspaceBootstrap }] = await Promise.all([import("./App"), import("./FirstRun"), import("./ErrorBoundary"), import("./WorkspaceBootstrap")]);
    root.render(<StrictMode><ErrorBoundary label="应用"><WorkspaceBootstrap>{import.meta.env.MODE === "portable" && !currentWorkspaceId ? <FirstRun>{() => <App />}</FirstRun> : <App />}</WorkspaceBootstrap></ErrorBoundary></StrictMode>);
  } catch (error) {
    root.render(<p role="alert">{error instanceof Error ? error.message : "无法打开用户空间"}，请返回主页或刷新重试。</p>);
  }
}
void start();
