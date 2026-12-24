/** "Associate Head Coach" and the like: "head coach" is there, but only as a deputy's title. A second job beside the
 *  head coach's ("Assistant Athletic Director / Head Coach") is not a deputy, so each part is read on its own. Interim
 *  and acting head coaches are in charge. Used where titles are read from school sites and where stored rows are
 *  shown: one parser stored deputies as head coaches until 2026-12-24, about 2% of coaches. */
export function isDeputyTitle(title: string | null | undefined): boolean {
  const parts = String(title ?? '').split(/\s*[/;,|&]\s*|\s+and\s+/i).filter((p) => /head coach/i.test(p));
  return parts.length > 0 && parts.every((p) => /\b(assistant|associate|assoc|asst|volunteer)\b/i.test(p));
}
/** A stored staff row that really is the head coach's. */
export const isHeadRow = (r: { is_head?: boolean | null; title?: string | null }): boolean => !!r.is_head && !isDeputyTitle(r.title);
