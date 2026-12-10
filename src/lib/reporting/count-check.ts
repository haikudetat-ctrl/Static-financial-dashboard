import type { ReadinessCheck } from "@/lib/reporting/types";
import type { CountResult } from "@/lib/supabase/count";

/**
 * A close-readiness check that passes when a count of open items is zero.
 * A check whose query failed does not pass: it says it couldn't be checked.
 */
export function countCheck(
  result: CountResult,
  spec: {
    label: string;
    severity: ReadinessCheck["severity"];
    clear: string;
    open: (count: number) => string;
  },
): ReadinessCheck {
  const { label, severity } = spec;
  if (result.error) {
    return {
      label,
      severity,
      pass: false,
      detail: `This couldn't be checked, so it isn't counted as clear. (${result.error.message})`,
    };
  }
  const count = result.count ?? 0;
  return {
    label,
    severity,
    pass: count === 0,
    detail: count === 0 ? spec.clear : spec.open(count),
  };
}
