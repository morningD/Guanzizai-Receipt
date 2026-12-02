import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { runSchoolPython } from "./school-runtime";

it("学校子进程只接收显式指定的工作空间身份", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "receipt-school-env-"));
  const oldId = process.env.RECEIPT_WORKSPACE_PROFILE_ID;
  const oldNamespace = process.env.RECEIPT_WORKSPACE_CREDENTIAL_NAMESPACE;
  try {
    process.env.RECEIPT_WORKSPACE_PROFILE_ID = "user-ambient";
    process.env.RECEIPT_WORKSPACE_CREDENTIAL_NAMESPACE = "ambient";
    const args = ["-c", "import os,json; print(json.dumps([os.getenv('RECEIPT_WORKSPACE_PROFILE_ID'),os.getenv('RECEIPT_WORKSPACE_CREDENTIAL_NAMESPACE')]))"];
    const [legacy, scoped] = await Promise.all([
      runSchoolPython(root, args, 10000),
      runSchoolPython(root, args, 10000, { profileId: "user-a", credentialNamespace: "scope-a" }),
    ]);
    expect(JSON.parse(legacy.stdout)).toEqual([null, null]);
    expect(JSON.parse(scoped.stdout)).toEqual(["user-a", "scope-a"]);
    expect(() => runSchoolPython(root, args, 10000, { profileId: "../invalid", credentialNamespace: "scope-a" })).toThrow();
  } finally {
    if (oldId === undefined) delete process.env.RECEIPT_WORKSPACE_PROFILE_ID; else process.env.RECEIPT_WORKSPACE_PROFILE_ID = oldId;
    if (oldNamespace === undefined) delete process.env.RECEIPT_WORKSPACE_CREDENTIAL_NAMESPACE; else process.env.RECEIPT_WORKSPACE_CREDENTIAL_NAMESPACE = oldNamespace;
    await rm(root, { recursive: true, force: true });
  }
});
