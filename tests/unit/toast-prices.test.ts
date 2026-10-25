import { describe, expect, it } from "vitest";
import { buildMenuPrices, planRecipePrices } from "@/lib/toast/prices";

describe("Toast recipe prices", () => {
  it("walks nested groups and skips conflicting or variable prices", () => {
    const prices = buildMenuPrices([
      {
        menuGroups: [
          {
            menuItems: [
              {
                guid: "a",
                name: "A",
                price: 16,
                pricingStrategy: "BASE_PRICE",
              },
              {
                guid: "b",
                name: "B",
                price: 12,
                pricingStrategy: "BASE_PRICE",
              },
              { guid: "c", name: "C", price: null },
              {
                guid: "d",
                name: "D",
                price: 10,
                pricingStrategy: "TIME_SPECIFIC_PRICE",
              },
            ],
            menuGroups: [
              {
                menuItems: [
                  { guid: "a", name: "A", price: 16 },
                  { guid: "b", name: "B", price: 8 },
                ],
              },
            ],
          },
        ],
      },
    ]);
    expect(prices.get("a")?.price).toBe(16);
    expect(prices.get("b")?.price).toBeNull();
    expect(prices.get("c")?.price).toBeNull();
    expect(prices.get("d")?.price).toBeNull();
  });
  it("uses GUID mappings or unique legacy names and rejects recipe conflicts", () => {
    const prices = buildMenuPrices([
      {
        menuGroups: [
          {
            menuItems: [
              { guid: "a", name: "A", price: 16 },
              { guid: "b", name: "B", price: 14 },
              { guid: "c", name: "Same", price: 10 },
              { guid: "d", name: "Same", price: 12 },
            ],
          },
        ],
      },
    ]);
    expect(
      planRecipePrices(prices, [
        { recipe_id: "r1", external_item_guid: "a" },
        { recipe_id: "r1", external_item_guid: "name:a" },
        { recipe_id: "r2", external_item_guid: "name:b" },
        { recipe_id: "r3", external_item_guid: "name:same" },
        { recipe_id: "r4", external_item_guid: "a" },
        { recipe_id: "r4", external_item_guid: "b" },
      ]),
    ).toEqual([
      { recipeId: "r1", price: 16 },
      { recipeId: "r2", price: 14 },
    ]);
  });
});
