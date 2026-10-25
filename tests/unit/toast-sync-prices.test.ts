import { expect, it, vi } from "vitest";
import { syncToastPrices } from "@/lib/toast/sync-prices";
import type {
  ToastConnectionCredentials,
  ToastSession,
} from "@/lib/toast/sync";
import type { createAdminClient } from "@/lib/supabase/admin";

it("limits writes to active menu recipes in the connected organization", async () => {
  const writes: unknown[] = [];
  const filters: unknown[] = [];
  const admin = {
    from: (table: string) => {
      const result =
        table === "recipe_menu_item_mappings"
          ? {
              data: [{ recipe_id: "r1", external_item_guid: "a" }],
              error: null,
            }
          : table === "toast_connections"
            ? { count: 1, error: null }
            : { data: [{ id: "r1" }], error: null };
      const chain = {
        select: () => chain,
        eq: (key: string, value: unknown) => {
          if (table === "recipes") filters.push([key, value]);
          return chain;
        },
        update: (value: unknown) => {
          writes.push(value);
          return chain;
        },
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve(result).then(resolve),
      };
      return chain;
    },
  } as unknown as ReturnType<typeof createAdminClient>;
  const session = {
    client: {
      get: vi
        .fn()
        .mockResolvedValue({
          menus: [
            {
              menuGroups: [
                { menuItems: [{ guid: "a", name: "A", price: 16 }] },
              ],
            },
          ],
        }),
    },
  } as unknown as ToastSession;
  const result = await syncToastPrices(
    { organizationId: "org" } as ToastConnectionCredentials,
    { admin, session },
  );
  expect(result).toEqual({ updated: 1, mapped: 1 });
  expect(writes).toEqual([{ menu_price: 16 }]);
  expect(filters).toEqual([
    ["id", "r1"],
    ["organization_id", "org"],
    ["recipe_type", "menu_item"],
    ["active", true],
  ]);
});

it("does not write when Toast returns an invalid menu response", async () => {
  const from = vi.fn();
  await expect(
    syncToastPrices({} as ToastConnectionCredentials, {
      admin: { from } as unknown as ReturnType<typeof createAdminClient>,
      session: {
        client: { get: vi.fn().mockResolvedValue({}) },
      } as unknown as ToastSession,
    }),
  ).rejects.toThrow("Toast returned no menus");
  expect(from).not.toHaveBeenCalled();
});
