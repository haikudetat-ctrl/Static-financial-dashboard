import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildMenuPrices,
  planRecipePrices,
  type PriceMenu,
} from "@/lib/toast/prices";
import {
  openToastSession,
  type ToastConnectionCredentials,
  type ToastSession,
} from "@/lib/toast/sync";

export async function syncToastPrices(
  connection: ToastConnectionCredentials,
  {
    admin = createAdminClient(),
    session,
  }: {
    admin?: ReturnType<typeof createAdminClient>;
    session?: ToastSession;
  } = {},
) {
  const activeSession =
    session ?? (await openToastSession(connection, { admin }));
  // Fetch current prices directly; older name-only session caches have no prices.
  const response = await activeSession.client.get<{ menus?: PriceMenu[] }>(
    "/menus/v2/menus",
  );
  if (!Array.isArray(response.menus) || !response.menus.length)
    throw new Error("Toast returned no menus; recipe prices were unchanged.");
  const { data: mappings, error } = await admin
    .from("recipe_menu_item_mappings")
    .select("recipe_id, external_item_guid")
    .eq("organization_id", connection.organizationId)
    .eq("source_system", "toast")
    .eq("active", true);
  if (error) throw new Error(error.message);
  // Recipes have an organization-wide price; do not let multiple locations race to overwrite it.
  const { count, error: locationError } = await admin
    .from("toast_connections")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", connection.organizationId)
    .eq("active", true);
  if (locationError) throw new Error(locationError.message);
  if (count !== 1)
    throw new Error(
      "Price sync requires one connected location per organization.",
    );
  const updates = planRecipePrices(
    buildMenuPrices(response.menus),
    mappings ?? [],
  );
  let updated = 0;
  for (const update of updates) {
    const { data, error: updateError } = await admin
      .from("recipes")
      .update({ menu_price: update.price })
      .eq("id", update.recipeId)
      .eq("organization_id", connection.organizationId)
      .eq("recipe_type", "menu_item")
      .eq("active", true)
      .select("id");
    if (updateError) throw new Error(updateError.message);
    updated += data?.length ?? 0;
  }
  return {
    updated,
    mapped: new Set((mappings ?? []).map((m) => m.recipe_id)).size,
  };
}
