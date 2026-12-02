import { pinyin } from "pinyin-pro";

export const validWorkspaceAlias = (value: string) => /^[a-z0-9]{1,60}(?:~[1-9][0-9]*)?$/.test(value);

/** 姓名用于生成可读地址，不参与数据目录或凭据的身份判断。 */
export function workspaceAliasBase(name: string) {
  const normalized = pinyin(name, { toneType: "none", type: "array" }).join("").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 60);
  return normalized || "user";
}

export function uniqueWorkspaceAlias(name: string, used: ReadonlySet<string>) {
  const base = workspaceAliasBase(name);
  let result = base;
  for (let n = 1; used.has(result); n++) result = `${base}~${n}`;
  return result;
}
