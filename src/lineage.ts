import type { Work } from "./blockers.ts";
import type { Read } from "./scan.ts";

// A stopped ancestor takes precedence over an old review or an agent's handoff.
// Unknown ancestry cannot authorize a correction.
export function ancestry(read: Read, company: string, projects:Set<string>, indexed?:Map<string,Work>) {
  const cache = new Map<string,Promise<Work>>();
  return async (issue: Work) => {
    const seen = new Set([issue.id]);
    let id = issue.parentId;
    while (id) {
      if (seen.has(id) || seen.size > 32) return "unknown";
      seen.add(id);
      if (!indexed?.has(id) && !cache.has(id)) cache.set(id,read<Work>("/issues/"+encodeURIComponent(id)));
      const parent: Work|null = indexed?.get(id) ?? await cache.get(id)!.catch(()=>null);
      if (!parent || parent.id!==id || parent.companyId!==company || parent.visibility!=="open" ||
          parent.hiddenAt || parent.privacyRootIssueId || (parent.projectId && !projects.has(parent.projectId))) return "unknown";
      if (parent.status==="cancelled") return "cancelled";
      if (!["backlog","todo","in_progress","blocked","in_review","done"].includes(parent.status)) return "unknown";
      id=parent.parentId;
    }
    return "clear";
  };
}
