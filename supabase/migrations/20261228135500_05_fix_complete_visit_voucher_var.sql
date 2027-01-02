-- ============================================================================
-- Migration 05: Fix unassigned record check in complete_visit when voucher is NULL
-- ============================================================================

create or replace function public.complete_visit(
  p_booking_id uuid,
  p_haircut_notes text default null,
  p_payment_method text default null,
  p_items jsonb default '[]'::jsonb,
  p_discount_amount numeric default 0,
  p_voucher_code text default null,
  p_award_stamp boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking record;
  v_branch record;
  v_barber record;
  v_caller_id uuid;
  v_sub_err jsonb;
  v_tx_id uuid := null;
  v_item jsonb;
  v_catalog record;
  v_qty integer;
  v_line_total numeric(12, 2);
  v_item_commission numeric(12, 2);
  v_subtotal numeric(12, 2) := 0;
  v_discount numeric(12, 2) := greatest(coalesce(p_discount_amount, 0), 0);
  v_total numeric(12, 2) := 0;
  v_total_commission numeric(12, 2) := 0;
  v_voucher_log_id uuid := null;
  v_stamp_result jsonb := null;
begin
  select * into v_booking
  from public.bookings bk
  where bk.id = p_booking_id
  for update;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BOOKING_NOT_FOUND',
      'message', 'Booking tidak ditemukan.'
    );
  end if;

  if not private.is_branch_staff(v_booking.branch_id) then
    return jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN',
      'message', 'Hanya staf cabang yang dapat menyelesaikan kunjungan.'
    );
  end if;

  v_sub_err := private.check_branch_subscription(v_booking.branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  if v_booking.status in ('completed', 'cancelled', 'no_show') then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_BOOKING_STATUS',
      'message', format('Booking sudah berstatus %s dan tidak dapat diselesaikan lagi.', v_booking.status)
    );
  end if;

  v_caller_id := private.current_profile_id();
  select * into v_branch from public.branches b where b.id = v_booking.branch_id;
  select * into v_barber from public.profiles p where p.id = v_booking.barber_id;

  if p_voucher_code is not null and trim(p_voucher_code) <> '' then
    select sl.id
    into v_voucher_log_id
    from public.stamp_logs sl
    where sl.voucher_code = upper(trim(p_voucher_code))
      and sl.branch_id = v_booking.branch_id
      and sl.log_type = 'redeem'
      and sl.voucher_used_at is null
    for update;

    if not found then
      return jsonb_build_object(
        'success', false,
        'error_code', 'INVALID_OR_USED_VOUCHER',
        'message', 'Kode voucher tidak valid atau sudah pernah digunakan.'
      );
    end if;
  end if;

  if v_branch.is_pos_enabled then
    if p_payment_method is null
       or p_payment_method not in ('cash', 'qris', 'transfer', 'debit', 'voucher') then
      return jsonb_build_object(
        'success', false,
        'error_code', 'POS_PAYMENT_METHOD_REQUIRED',
        'message', 'POS aktif: wajib menyertakan payment_method (cash, qris, transfer, debit, voucher).'
      );
    end if;

    if p_items is null
       or jsonb_typeof(p_items) <> 'array'
       or jsonb_array_length(p_items) = 0 then
      return jsonb_build_object(
        'success', false,
        'error_code', 'POS_ITEMS_REQUIRED',
        'message', 'POS aktif: wajib menyertakan minimal 1 item layanan atau produk di p_items.'
      );
    end if;

    for v_item in select * from jsonb_array_elements(p_items) loop
      v_qty := coalesce((v_item ->> 'quantity')::integer, 1);
      if v_qty <= 0 then
        return jsonb_build_object(
          'success', false,
          'error_code', 'INVALID_ITEM_QUANTITY',
          'message', 'Quantity item harus lebih besar dari 0.'
        );
      end if;

      if nullif(trim(coalesce(v_item ->> 'catalog_item_id', '')), '') is null then
        return jsonb_build_object(
          'success', false,
          'error_code', 'CATALOG_ITEM_NOT_FOUND',
          'message', 'Setiap item wajib menyertakan catalog_item_id yang valid.'
        );
      end if;

      if not exists (
        select 1
        from public.catalog_items c
        where c.id = (v_item ->> 'catalog_item_id')::uuid
          and c.branch_id = v_booking.branch_id
          and c.is_active = true
      ) then
        return jsonb_build_object(
          'success', false,
          'error_code', 'CATALOG_ITEM_NOT_FOUND',
          'message', format('Item katalog %s tidak ditemukan atau tidak aktif di cabang ini.', v_item ->> 'catalog_item_id')
        );
      end if;
    end loop;

    insert into public.transactions (
      branch_id,
      booking_id,
      barber_id,
      customer_id,
      cashier_id,
      payment_method,
      payment_status,
      voucher_code,
      notes,
      paid_at
    )
    values (
      v_booking.branch_id,
      v_booking.id,
      v_booking.barber_id,
      v_booking.customer_id,
      v_caller_id,
      p_payment_method,
      'paid',
      case when p_voucher_code is not null then upper(trim(p_voucher_code)) else null end,
      p_haircut_notes,
      now()
    )
    returning id into v_tx_id;

    for v_item in select * from jsonb_array_elements(p_items) loop
      v_qty := coalesce((v_item ->> 'quantity')::integer, 1);

      select c.*
      into v_catalog
      from public.catalog_items c
      where c.id = (v_item ->> 'catalog_item_id')::uuid
        and c.branch_id = v_booking.branch_id
        and c.is_active = true;

      v_line_total := round(v_catalog.price * v_qty, 2);

      if v_catalog.commission_eligible then
        v_item_commission := round(v_line_total * (coalesce(v_barber.commission_rate, 0) / 100.0), 2);
      else
        v_item_commission := 0;
      end if;

      insert into public.transaction_items (
        transaction_id,
        branch_id,
        catalog_item_id,
        item_name,
        item_type,
        quantity,
        unit_price,
        line_total,
        commission_rate_snapshot,
        commission_amount
      )
      values (
        v_tx_id,
        v_booking.branch_id,
        v_catalog.id,
        v_catalog.name,
        v_catalog.item_type,
        v_qty,
        v_catalog.price,
        v_line_total,
        case when v_catalog.commission_eligible then coalesce(v_barber.commission_rate, 0) else 0 end,
        v_item_commission
      );

      v_subtotal := v_subtotal + v_line_total;
      v_total_commission := v_total_commission + v_item_commission;
    end loop;

    v_total := greatest(v_subtotal - v_discount, 0);

    update public.transactions t
    set subtotal = v_subtotal,
        discount_amount = v_discount,
        total_amount = v_total,
        barber_commission = v_total_commission,
        updated_at = now()
    where t.id = v_tx_id;
  end if;

  if v_voucher_log_id is not null then
    update public.stamp_logs sl
    set voucher_used_at = now(),
        voucher_used_booking_id = v_booking.id
    where sl.id = v_voucher_log_id;
  end if;

  update public.bookings bk
  set status = 'completed',
      haircut_notes = coalesce(p_haircut_notes, bk.haircut_notes),
      completed_at = now(),
      updated_at = now()
  where bk.id = v_booking.id;

  if v_booking.customer_id is not null then
    update public.member_cards mc
    set last_visit_at = now(),
        updated_at = now()
    where mc.branch_id = v_booking.branch_id
      and mc.customer_id = v_booking.customer_id;

    if coalesce(p_award_stamp, true) then
      v_stamp_result := private.award_member_stamp_internal(
        v_booking.branch_id,
        v_booking.customer_id,
        v_booking.id,
        v_tx_id,
        v_caller_id
      );
    end if;
  end if;

  return jsonb_build_object(
    'success', true,
    'pos_enabled', v_branch.is_pos_enabled,
    'booking_id', v_booking.id,
    'status', 'completed',
    'haircut_notes', p_haircut_notes,
    'completed_at', now(),
    'transaction', case
      when v_tx_id is not null then jsonb_build_object(
        'id', v_tx_id,
        'payment_method', p_payment_method,
        'subtotal', v_subtotal,
        'discount_amount', v_discount,
        'total_amount', v_total,
        'barber_commission_rate', coalesce(v_barber.commission_rate, 0),
        'barber_commission', v_total_commission
      )
      else null
    end,
    'stamp_result', v_stamp_result
  );
end;
$$;
