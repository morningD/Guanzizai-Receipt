import path from "node:path";

type WorkspaceLifecycle = { inFlight: number; frozen: boolean; hasBackgroundWork?: () => boolean; stopTimers?: () => void; flushLogs?: () => Promise<void> };
const states = new Map<string, WorkspaceLifecycle>();
const keyFor = (baseRoot: string, profileId: string) => `${path.resolve(baseRoot)}\0${profileId}`;
const stateFor = (baseRoot: string, profileId: string) => {
  const key = keyFor(baseRoot, profileId);
  let state = states.get(key);
  if (!state) { state = { inFlight: 0, frozen: false }; states.set(key, state); }
  return state;
};

export function enterWorkspaceRequest(baseRoot: string, profileId: string) {
  const state = stateFor(baseRoot, profileId);
  if (state.frozen) return null;
  state.inFlight++;
  let done = false;
  return () => { if (!done) { done = true; state.inFlight--; } };
}

export function registerWorkspaceRuntime(baseRoot: string, profileId: string, runtime: Pick<WorkspaceLifecycle, "hasBackgroundWork" | "stopTimers" | "flushLogs">) {
  Object.assign(stateFor(baseRoot, profileId), runtime);
}

export async function flushWorkspaceLogs(baseRoot: string, profileId: string) {
  const state = stateFor(baseRoot, profileId);
  if (!state.frozen) throw new Error("用户空间尚未冻结");
  await state.flushLogs?.();
}

/** 拦截新请求，只有没有进行中请求和后台工作时才允许移动数据。 */
export function freezeWorkspace(baseRoot: string, profileId: string) {
  const state = stateFor(baseRoot, profileId);
  if (state.frozen) throw new Error("用户正在移入回收站");
  state.frozen = true;
  state.stopTimers?.();
  if (state.inFlight || state.hasBackgroundWork?.()) {
    state.frozen = false;
    throw new Error("该用户有任务正在运行，请等待结束后重试");
  }
}

export function thawWorkspace(baseRoot: string, profileId: string) {
  stateFor(baseRoot, profileId).frozen = false;
}
