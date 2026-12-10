import { describe, expect, it } from "vitest";

import { countCheck } from "@/lib/reporting/count-check";
import { exactCount } from "@/lib/supabase/count";

const failed = {
  count: null,
  error: { message: "column invoice_lines.organization_id does not exist" },
};

describe("exactCount", () => {
  it("returns the count from a successful query", () => {
    expect(exactCount({ count: 4, error: null }, "invoice lines")).toBe(4);
    expect(exactCount({ count: null, error: null }, "invoice lines")).toBe(0);
  });

  it("refuses to read a failed query as zero", () => {
    expect(() => exactCount(failed, "unmatched invoice lines")).toThrow(
      /unmatched invoice lines.*organization_id does not exist/,
    );
  });
});

describe("countCheck", () => {
  const spec = {
    label: "All invoice lines mapped to inventory items",
    severity: "incomplete" as const,
    clear: "No unmapped invoice lines.",
    open: (count: number) => `${count} invoice line(s) are unmapped.`,
  };

  it("passes when nothing is open", () => {
    expect(countCheck({ count: 0, error: null }, spec)).toMatchObject({
      pass: true,
      detail: "No unmapped invoice lines.",
    });
  });

  it("fails with the count when something is open", () => {
    expect(countCheck({ count: 3, error: null }, spec)).toMatchObject({
      pass: false,
      detail: "3 invoice line(s) are unmapped.",
    });
  });

  it("fails, and says why, when the check itself could not run", () => {
    const check = countCheck(failed, spec);
    expect(check.pass).toBe(false);
    expect(check.detail).toMatch(/couldn't be checked/i);
  });
});
