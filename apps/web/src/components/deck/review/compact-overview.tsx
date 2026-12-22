import type { BracketLimitUse } from "@mtg/core/commander";
import type { ReviewIssue, ReviewVerdict } from "@mtg/core/journey";
import { cn } from "cn";
import { SUBSECTION_TITLE } from "@/lib/constants";
import { issueWords } from "./review-issues";
import { checksLine, verdictHeadline } from "./review-verdict";

/** The overview beside a correction: the verdict and the issues with their counts, nothing to press. */
export function CompactOverview({
  verdict,
  issues,
  limits,
}: {
  verdict: ReviewVerdict;
  issues: readonly ReviewIssue[];
  limits: readonly BracketLimitUse[];
}) {
  const checks = checksLine(verdict);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className={SUBSECTION_TITLE}>{verdictHeadline(verdict)}</h3>
        {checks && <p className="text-sm text-muted-foreground">{checks}</p>}
      </div>
      {issues.length > 0 && (
        <ul aria-label="To review" className="flex flex-col divide-y divide-seam border-t border-seam">
          {issues.map((issue) => {
            const { title, detail, icon: Icon, tone } = issueWords(issue, limits);
            return (
              <li key={`${issue.kind}:${issue.key}`} className="flex items-start gap-2 py-2 text-sm">
                <Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", tone)} />
                <span className="flex min-w-0 flex-col">
                  <span className="font-semibold">{title}</span>
                  <span className="text-xs text-muted-foreground">{detail}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
