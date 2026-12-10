begin;

create extension if not exists pgtap with schema extensions;

select plan(16);

-- An item with no purchase or count unit, and a vendor that has never said
-- how much one unit holds: the pack size is unknown.
insert into public.vendors (id, organization_id, name, vendor_type)
values (
  '61000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000001',
  'Guard Test Vendor',
  'plcb'
);

insert into public.inventory_items (
  id, organization_id, name, base_unit_id, is_purchased
)
select
  '61000000-0000-0000-0000-000000000002',
  '10000000-0000-0000-0000-000000000001',
  'Mystery Amaro',
  unit.id,
  true
from public.units unit
where unit.organization_id = '10000000-0000-0000-0000-000000000001'
  and unit.name = 'Milliliter';

-- 1: dated inside the open June period, so approval receives it into stock.
insert into public.invoices (
  id, organization_id, location_id, vendor_id, invoice_number, invoice_date,
  status, total_amount
)
values
  (
    '61000000-0000-0000-0000-000000000011',
    '10000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000011',
    '61000000-0000-0000-0000-000000000001',
    'GUARD-OPEN', '2026-06-15', 'extracted', 120
  ),
  -- 2: dated before any period, so approval records prices only.
  (
    '61000000-0000-0000-0000-000000000012',
    '10000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000011',
    '61000000-0000-0000-0000-000000000001',
    'GUARD-OLD', '2026-05-15', 'extracted', 120
  ),
  -- 3: reviewed by hand and approved without the one-step function.
  (
    '61000000-0000-0000-0000-000000000013',
    '10000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000011',
    '61000000-0000-0000-0000-000000000001',
    'GUARD-DIRECT', '2026-05-16', 'reviewed', 120
  ),
  -- 4: a typo year, like the two posted in production as 2202.
  (
    '61000000-0000-0000-0000-000000000014',
    '10000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000011',
    '61000000-0000-0000-0000-000000000001',
    'GUARD-2202', '2202-09-25', 'extracted', 120
  ),
  -- 5: same unknown item, but the vendor item now carries a pack size.
  (
    '61000000-0000-0000-0000-000000000015',
    '10000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000011',
    '61000000-0000-0000-0000-000000000001',
    'GUARD-KNOWN', '2026-06-16', 'extracted', 120
  );

insert into public.invoice_lines (
  invoice_id, line_index, vendor_product_code, product_description, pack_size,
  quantity_invoiced, unit_price, line_total, inventory_item_id
)
select invoice.id, 1, 'MYSTERY-1', 'Mystery Amaro', '', 2, 60, 120,
  '61000000-0000-0000-0000-000000000002'
from public.invoices invoice
where invoice.vendor_id = '61000000-0000-0000-0000-000000000001';

set local role authenticated;
select set_config(
  'request.jwt.claim.sub',
  '00000000-0000-0000-0000-000000000001',
  true
);

-- Reported issue 1: unknown pack size on an invoice that goes into stock.
select throws_ok(
  $$ select public.post_vendor_invoice('61000000-0000-0000-0000-000000000011') $$,
  'P0001',
  'No pack size for Mystery Amaro: set how much one unit holds before approving',
  'unknown pack size asks for the pack size when receiving into stock'
);
select is(
  (select status::text from public.invoices
   where id = '61000000-0000-0000-0000-000000000011'),
  'extracted',
  'a refused invoice keeps its status'
);
select is(
  (select count(*)::integer from public.receipts
   where vendor_id = '61000000-0000-0000-0000-000000000001'),
  0,
  'a refused invoice leaves no receipt behind'
);

-- The same hole on the prices-only path.
select throws_ok(
  $$ select public.post_vendor_invoice('61000000-0000-0000-0000-000000000012') $$,
  'P0001',
  'No pack size for Mystery Amaro: set how much one unit holds before approving',
  'unknown pack size asks for the pack size when only prices are recorded'
);

-- Approving a hand-reviewed invoice must not crash in the cost trigger.
select lives_ok(
  $$ select public.approve_invoice('61000000-0000-0000-0000-000000000013') $$,
  'direct approval with an unknown pack size does not raise a raw error'
);
select is(
  (select count(*)::integer from public.item_cost_history
   where invoice_id = '61000000-0000-0000-0000-000000000013'),
  0,
  'no cost is recorded for a line whose pack size is unknown'
);

-- A date far in the future is a typo, not an invoice.
select throws_ok(
  $$ select public.post_vendor_invoice('61000000-0000-0000-0000-000000000014') $$,
  'P0001',
  'Check the invoice date: Sep 25, 2202 is in the future',
  'a far-future invoice date is refused'
);

-- Once the pack size is known, the same line approves and costs correctly.
reset role;
insert into public.vendor_items (
  organization_id, vendor_id, inventory_item_id, vendor_product_code,
  vendor_product_name, pack_size, base_quantity_per_purchase_unit
)
values (
  '10000000-0000-0000-0000-000000000001',
  '61000000-0000-0000-0000-000000000001',
  '61000000-0000-0000-0000-000000000002',
  'MYSTERY-1', 'Mystery Amaro', '1 x 750 ml', 750
);
set local role authenticated;

select is(
  public.post_vendor_invoice('61000000-0000-0000-0000-000000000015'),
  'received',
  'a known pack size receives the invoice into stock'
);
select is(
  (select line.quantity_received_base
   from public.receipt_lines line
   join public.invoice_lines invoice_line on invoice_line.receipt_line_id = line.id
   where invoice_line.invoice_id = '61000000-0000-0000-0000-000000000015'),
  1500::numeric,
  'received quantity is units times pack size'
);
select is(
  (select round(history.base_unit_cost, 4) from public.item_cost_history history
   where history.invoice_id = '61000000-0000-0000-0000-000000000015'),
  0.0800::numeric,
  'cost per base unit is case price over pack size'
);
select is(
  public.post_vendor_invoice('61000000-0000-0000-0000-000000000011'),
  'received',
  'the refused invoice approves once the pack size is set'
);
select is(
  public.post_vendor_invoice('61000000-0000-0000-0000-000000000012'),
  'prices',
  'the older invoice records prices once the pack size is set'
);

-- Trigger functions are not callable through the API.
reset role;
select ok(
  not has_function_privilege('anon', 'public.seed_fiscal_calendar()', 'execute')
    and not has_function_privilege('authenticated', 'public.seed_fiscal_calendar()', 'execute'),
  'seed_fiscal_calendar is not executable by API roles'
);
select ok(
  not has_function_privilege('anon', 'public.record_invoice_costs()', 'execute')
    and not has_function_privilege('authenticated', 'public.record_invoice_costs()', 'execute'),
  'record_invoice_costs is not executable by API roles'
);
select ok(
  not has_function_privilege('anon', 'public.raise_price_alert()', 'execute')
    and not has_function_privilege('authenticated', 'public.raise_price_alert()', 'execute'),
  'raise_price_alert is not executable by API roles'
);
select ok(
  not has_function_privilege('anon', 'public.learn_invoice_line_match()', 'execute')
    and not has_function_privilege('authenticated', 'public.learn_invoice_line_match()', 'execute'),
  'learn_invoice_line_match is not executable by API roles'
);

select * from finish();
rollback;
