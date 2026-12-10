import { shiftDate } from "@/lib/inventory/count-period";
import { countCheck } from "@/lib/reporting/count-check";
import { createClient } from "@/lib/supabase/server";
import type { ReadinessCheck } from "@/lib/reporting/types";

export async function checkCloseReadiness(
  organizationId: string,
  locationId: string,
  periodId: string,
): Promise<ReadinessCheck[]> {
  const supabase = await createClient();

  const { data: period } = await supabase
    .from("inventory_periods")
    .select("period_start, period_end")
    .eq("id", periodId)
    .single();

  if (!period) return [];

  const checks: ReadinessCheck[] = [];

  // 1–2. Opening and closing full counts, found by the business date they
  // record (the opening is usually the previous period's closing count).
  const { data: fullCounts } = await supabase
    .from("inventory_counts")
    .select("count_date")
    .eq("organization_id", organizationId)
    .eq("location_id", locationId)
    .eq("count_type", "full")
    .eq("status", "approved")
    .gte("count_date", shiftDate(period.period_start, -7))
    .lte("count_date", shiftDate(period.period_end, 7));
  const dates = (fullCounts ?? []).map((count) => count.count_date as string);
  const openingDate = dates
    .filter((date) => date <= shiftDate(period.period_start, 2))
    .sort()
    .at(-1);
  const closingDate = dates
    .filter(
      (date) =>
        date >= shiftDate(period.period_end, -2) &&
        (!openingDate || date > openingDate),
    )
    .sort()
    .at(-1);
  const checkpoints = dates.filter(
    (date) =>
      (!openingDate || date > openingDate) &&
      date < shiftDate(period.period_end, -2),
  ).length;
  const dayLabel = (date: string) =>
    new Date(`${date}T12:00:00`).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });

  checks.push({
    label: "Opening inventory count approved",
    pass: Boolean(openingDate),
    severity: "blocking",
    detail: openingDate
      ? `Full count of the ${dayLabel(openingDate)} close.`
      : "No approved full count on or just before the period's first day.",
  });

  checks.push({
    label: "Closing inventory count approved",
    pass: Boolean(closingDate),
    severity: "blocking",
    detail: closingDate
      ? `Full count of the ${dayLabel(closingDate)} close${
          checkpoints
            ? `, with ${checkpoints} mid-period checkpoint${checkpoints === 1 ? "" : "s"}`
            : ""
        }.`
      : checkpoints
        ? `${checkpoints} mid-period checkpoint${checkpoints === 1 ? "" : "s"} approved; the closing count is still due.`
        : "No approved full count at the end of the period.",
  });

  // 3. No unapproved invoices in period
  checks.push(
    countCheck(
      await supabase
        .from("invoices")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", organizationId)
        .eq("location_id", locationId)
        .not("status", "in", '("posted","rejected")')
        .gte("invoice_date", period.period_start)
        .lte("invoice_date", period.period_end),
      {
        label: "All invoices approved",
        severity: "blocking",
        clear: "No unapproved invoices.",
        open: (count) => `${count} invoice(s) still need approval.`,
      },
    ),
  );

  // 4. Every sold item has active recipe mapping. Unmapped items post with
  // no recipe, so they count toward sales but carry no theoretical cost.
  const unmappedSales = await supabase
    .from("sales_items")
    .select("item_guid, sales_business_days!inner(location_id, business_date)")
    .is("recipe_id", null)
    .eq("sales_business_days.location_id", locationId)
    .gte("sales_business_days.business_date", period.period_start)
    .lte("sales_business_days.business_date", period.period_end);
  checks.push(
    countCheck(
      {
        count: new Set((unmappedSales.data ?? []).map((item) => item.item_guid))
          .size,
        error: unmappedSales.error,
      },
      {
        label: "All sold items mapped to recipes",
        severity: "incomplete",
        clear: "All sold items are mapped.",
        open: (count) => `${count} sold item(s) have no recipe mapping.`,
      },
    ),
  );

  // 5. Every invoice line mapped to inventory item. Lines carry no
  // organization of their own; they are scoped through their invoice.
  checks.push(
    countCheck(
      await supabase
        .from("invoice_lines")
        .select("id, invoices!inner(organization_id, location_id)", {
          count: "exact",
          head: true,
        })
        .eq("invoices.organization_id", organizationId)
        .eq("invoices.location_id", locationId)
        .is("inventory_item_id", null),
      {
        label: "All invoice lines mapped to inventory items",
        severity: "incomplete",
        clear: "No unmapped invoice lines.",
        open: (count) => `${count} invoice line(s) are unmapped.`,
      },
    ),
  );

  // 6. No negative physical inventory
  checks.push(
    countCheck(
      await supabase
        .from("inventory_on_hand")
        .select("*", { count: "exact", head: true })
        .eq("organization_id", organizationId)
        .eq("location_id", locationId)
        .lt("quantity", 0),
      {
        label: "No negative physical inventory",
        severity: "blocking",
        clear: "No negative inventory.",
        open: (count) => `${count} item(s) have negative physical inventory.`,
      },
    ),
  );

  // 7. No source documents still waiting to be processed
  checks.push(
    countCheck(
      await supabase
        .from("source_imports")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", organizationId)
        .eq("location_id", locationId)
        .in("status", ["staged", "extracting", "mapping"]),
      {
        label: "No source documents waiting",
        severity: "estimated",
        clear: "Every uploaded document has been processed.",
        open: (count) =>
          `${count} uploaded document(s) haven't finished processing.`,
      },
    ),
  );

  return checks;
}
