/** Only fixed, unambiguous menu prices can populate a recipe's single price. */
type MenuItem = {
  guid?: string;
  name?: string;
  price?: number | null;
  pricingStrategy?: string;
};
type MenuGroup = { menuItems?: MenuItem[]; menuGroups?: MenuGroup[] };
export type PriceMenu = { menuGroups?: MenuGroup[] };
type MenuPrice = { name: string; price: number | null };
export type MenuPrices = Map<string, MenuPrice>;

export function buildMenuPrices(menus: PriceMenu[]): MenuPrices {
  const prices: MenuPrices = new Map();
  const walk = (group: MenuGroup) => {
    for (const item of group.menuItems ?? []) {
      if (!item.guid) continue;
      const fixed =
        !item.pricingStrategy ||
        ["BASE_PRICE", "MENU_SPECIFIC_PRICE"].includes(item.pricingStrategy);
      const price =
        fixed &&
        typeof item.price === "number" &&
        Number.isFinite(item.price) &&
        item.price >= 0
          ? Math.round(item.price * 100) / 100
          : null;
      const previous = prices.get(item.guid);
      prices.set(item.guid, {
        name: item.name ?? "",
        price: previous && previous.price !== price ? null : price,
      });
    }
    for (const child of group.menuGroups ?? []) walk(child);
  };
  for (const menu of menus)
    for (const group of menu.menuGroups ?? []) walk(group);
  return prices;
}

export function planRecipePrices(
  prices: MenuPrices,
  mappings: Array<{ recipe_id: string; external_item_guid: string }>,
) {
  const byName = new Map<string, MenuPrice[]>();
  for (const item of prices.values()) {
    const key = `name:${item.name.trim().toLowerCase()}`;
    byName.set(key, [...(byName.get(key) ?? []), item]);
  }
  const byRecipe = new Map<string, Set<number | null>>();
  for (const mapping of mappings) {
    const matches = mapping.external_item_guid.startsWith("name:")
      ? byName.get(mapping.external_item_guid)
      : undefined;
    const item =
      prices.get(mapping.external_item_guid) ??
      (matches?.length === 1 ? matches[0] : undefined);
    // Missing legacy aliases do not override a valid GUID mapping.
    if (!item && !matches) continue;
    const candidates =
      byRecipe.get(mapping.recipe_id) ?? new Set<number | null>();
    candidates.add(item?.price ?? null);
    byRecipe.set(mapping.recipe_id, candidates);
  }
  return [...byRecipe].flatMap(([recipeId, candidates]) => {
    const price = [...candidates][0];
    return candidates.size === 1 && price !== null ? [{ recipeId, price }] : [];
  });
}
