-- Reported issue: approving an invoice whose pack size is unknown raised
-- "null value in column quantity_received_base". The guard was written as
-- `if not (per_unit_base > 0)`; with a null pack size that condition is null,
-- the IF is skipped and the insert hits the NOT NULL constraint.
--
-- This migration makes the pack-size lookup one function, checks it before
-- anything is written, refuses far-future invoice dates, and takes trigger
-- functions out of the API.

/**
 * Base units in one invoiced unit of an item from a vendor: the vendor item's
 * pack size when known, else the item's purchase or count unit. Null when
 * neither says how much one unit holds.
 */
create or replace function public.invoice_line_pack_quantity(
  target_vendor_id uuid,
  target_item_id uuid,
  product_code text
)
returns numeric
language sql
stable
set search_path = ''
as $$
  select nullif(greatest(coalesce(
    (
      select vendor_item.base_quantity_per_purchase_unit
      from public.vendor_items vendor_item
      where vendor_item.vendor_id = target_vendor_id
        and vendor_item.inventory_item_id = target_item_id
        and vendor_item.base_quantity_per_purchase_unit > 0
      order by (vendor_item.vendor_product_code = product_code) desc,
        vendor_item.is_preferred desc, vendor_item.created_at desc
      limit 1
    ),
    (
      select unit.conversion_factor_to_base
      from public.inventory_items item
      join public.units unit on unit.id = coalesce(item.purchase_unit_id, item.count_unit_id)
      where item.id = target_item_id
    ),
    0
  ), 0), 0);
$$;

revoke all on function public.invoice_line_pack_quantity(uuid, uuid, text) from public, anon;
grant execute on function public.invoice_line_pack_quantity(uuid, uuid, text) to authenticated, service_role;

-- Older invoices must not overwrite a vendor item's newer last price.
create or replace function public.record_invoice_costs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  line record;
  per_unit_base numeric;
  matched_vendor_item uuid;
begin
  if new.status <> 'posted' or old.status = 'posted' then
    return new;
  end if;

  for line in
    select invoice_line.*, item.purchase_unit_id, item.count_unit_id, item.base_unit_id
    from public.invoice_lines invoice_line
    join public.inventory_items item on item.id = invoice_line.inventory_item_id
    where invoice_line.invoice_id = new.id
      and invoice_line.quantity_invoiced > 0
      and not exists (
        select 1 from public.item_cost_history history
        where history.invoice_line_id = invoice_line.id
      )
  loop
    select vendor_item.id, vendor_item.base_quantity_per_purchase_unit
    into matched_vendor_item, per_unit_base
    from public.vendor_items vendor_item
    where vendor_item.vendor_id = new.vendor_id
      and vendor_item.inventory_item_id = line.inventory_item_id
      and vendor_item.base_quantity_per_purchase_unit > 0
    order by (vendor_item.vendor_product_code = line.vendor_product_code) desc,
      vendor_item.is_preferred desc, vendor_item.created_at desc
    limit 1;

    if per_unit_base is null then
      select unit.conversion_factor_to_base into per_unit_base
      from public.units unit
      where unit.id = coalesce(line.purchase_unit_id, line.count_unit_id);
    end if;
    -- `not (null > 0)` is null, which an IF treats as false: test for null outright.
    if per_unit_base is null or per_unit_base <= 0 then
      matched_vendor_item := null;
      per_unit_base := null;
      continue;
    end if;

    insert into public.item_cost_history (
      organization_id, location_id, inventory_item_id, vendor_id, vendor_item_id,
      invoice_id, invoice_line_id, effective_date, case_price, base_unit_cost,
      base_quantity, pack_size_text, cost_source
    )
    values (
      new.organization_id, new.location_id, line.inventory_item_id, new.vendor_id,
      matched_vendor_item, new.id, line.id, new.invoice_date,
      line.line_total / line.quantity_invoiced,
      line.line_total / line.quantity_invoiced / per_unit_base,
      per_unit_base, line.pack_size, 'vendor_invoice'
    );

    if matched_vendor_item is not null and not exists (
      select 1 from public.item_cost_history history
      where history.vendor_item_id = matched_vendor_item
        and history.effective_date > new.invoice_date
    ) then
      update public.vendor_items
      set last_case_price = line.line_total / line.quantity_invoiced,
          last_unit_cost = line.line_total / line.quantity_invoiced / per_unit_base
      where id = matched_vendor_item;
    end if;
    matched_vendor_item := null;
    per_unit_base := null;
  end loop;
  return new;
end;
$$;

/**
 * Approves an invoice in one step. Returns 'received' when the goods went
 * into stock (the invoice date falls in an open period) or 'prices' when
 * only its prices were recorded (an older invoice).
 */
create or replace function public.post_vendor_invoice(target_invoice_id uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  target_invoice public.invoices%rowtype;
  target_period public.inventory_periods%rowtype;
  new_receipt_id uuid;
  line record;
  per_unit_base numeric;
  storage_id uuid;
  new_receipt_line_id uuid;
  missing_pack text;
begin
  select * into target_invoice
  from public.invoices
  where id = target_invoice_id
  for update;

  if target_invoice.id is null then
    raise exception 'Invoice not found';
  end if;
  if not public.is_organization_manager(target_invoice.organization_id) then
    raise exception 'Manager access required' using errcode = '42501';
  end if;
  if target_invoice.status = 'posted' then
    return 'posted';
  end if;
  if target_invoice.status = 'rejected' then
    raise exception 'Invoice was rejected';
  end if;
  if target_invoice.invoice_date < date '2000-01-01' then
    raise exception 'Set the invoice date before approving';
  end if;
  if target_invoice.invoice_date > current_date + 60 then
    raise exception 'Check the invoice date: % is in the future',
      to_char(target_invoice.invoice_date, 'Mon FMDD, YYYY');
  end if;
  if exists (
    select 1 from public.invoice_lines invoice_line
    where invoice_line.invoice_id = target_invoice.id
      and invoice_line.inventory_item_id is null
  ) then
    raise exception 'Match every line to an item before approving';
  end if;

  -- Every line needs a pack size, whether the goods go into stock or only
  -- the price is recorded: without one there is no cost per base unit.
  select invoice_line.product_description into missing_pack
  from public.invoice_lines invoice_line
  where invoice_line.invoice_id = target_invoice.id
    and invoice_line.quantity_invoiced > 0
    and public.invoice_line_pack_quantity(
      target_invoice.vendor_id, invoice_line.inventory_item_id,
      invoice_line.vendor_product_code
    ) is null
  order by invoice_line.line_index
  limit 1;
  if found then
    raise exception 'No pack size for %: set how much one unit holds before approving',
      missing_pack;
  end if;

  select * into target_period
  from public.inventory_periods period
  where period.location_id = target_invoice.location_id
    and target_invoice.invoice_date between period.period_start and period.period_end
    and period.status <> 'closed'
  limit 1;

  -- Receive into stock when the invoice falls in an open period and no
  -- line is tied to a receipt already.
  if target_period.id is not null and not exists (
    select 1 from public.invoice_lines invoice_line
    where invoice_line.invoice_id = target_invoice.id
      and invoice_line.receipt_line_id is not null
  ) then
    insert into public.receipts (
      organization_id, location_id, vendor_id, status, received_by, received_at, notes
    )
    values (
      target_invoice.organization_id, target_invoice.location_id, target_invoice.vendor_id,
      'draft', auth.uid(),
      (target_invoice.invoice_date + time '12:00') at time zone 'America/New_York',
      'Invoice ' || target_invoice.invoice_number
    )
    returning id into new_receipt_id;

    for line in
      select invoice_line.*, item.default_storage_location_id
      from public.invoice_lines invoice_line
      join public.inventory_items item on item.id = invoice_line.inventory_item_id
      where invoice_line.invoice_id = target_invoice.id
        and invoice_line.quantity_invoiced > 0
    loop
      per_unit_base := public.invoice_line_pack_quantity(
        target_invoice.vendor_id, line.inventory_item_id, line.vendor_product_code
      );

      storage_id := coalesce(
        line.default_storage_location_id,
        (
          select placement.storage_location_id
          from public.storage_location_items placement
          join public.storage_locations zone on zone.id = placement.storage_location_id
          where placement.inventory_item_id = line.inventory_item_id
            and zone.location_id = target_invoice.location_id
          order by zone.walk_order
          limit 1
        ),
        (
          select zone.id from public.storage_locations zone
          where zone.location_id = target_invoice.location_id and zone.active
          order by (zone.name = 'Unassigned') desc, zone.walk_order desc
          limit 1
        )
      );

      insert into public.receipt_lines (
        receipt_id, inventory_item_id, storage_location_id, quantity_received,
        quantity_received_base, unit_price
      )
      values (
        new_receipt_id, line.inventory_item_id, storage_id, line.quantity_invoiced,
        line.quantity_invoiced * per_unit_base, line.line_total / line.quantity_invoiced
      )
      returning id into new_receipt_line_id;

      update public.invoice_lines
      set receipt_line_id = new_receipt_line_id
      where id = line.id;
      per_unit_base := null;
    end loop;

    perform public.post_receipt(new_receipt_id);
  end if;

  update public.invoices
  set status = 'reviewed', reviewed_by = coalesce(reviewed_by, auth.uid())
  where id = target_invoice.id
    and status in ('uploaded', 'extracted');

  perform public.approve_invoice(target_invoice.id);

  return case when new_receipt_id is not null then 'received' else 'prices' end;
end;
$$;

grant execute on function public.post_vendor_invoice(uuid) to authenticated;

-- Trigger functions run from their triggers whatever the EXECUTE grants say;
-- nothing should be able to call them through /rest/v1/rpc.
revoke all on function public.record_invoice_costs() from public, anon, authenticated;
revoke all on function public.raise_price_alert() from public, anon, authenticated;
revoke all on function public.learn_invoice_line_match() from public, anon, authenticated;
revoke all on function public.seed_fiscal_calendar() from public, anon, authenticated;
