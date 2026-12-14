import type { FeishuOwner } from "./types"

/** 展示与无障碍文案采用相同人员顺序，不按姓名合并不同 ID。 */
export function ownerNames(
  owner: string | null,
  owners?: FeishuOwner[] | null,
): string[] {
  if (owners?.length)
    return owners.map((person) => person.name.trim() || "姓名待补充")
  return (
    owner
      ?.split("、")
      .map((name) => name.trim())
      .filter(Boolean) ?? []
  )
}
