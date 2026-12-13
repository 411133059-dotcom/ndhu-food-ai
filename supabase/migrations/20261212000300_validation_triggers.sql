-- ============================================================================
-- 志學食光｜正式資料庫 migration 3/5：資料驗證與更新紀錄 trigger
--  1. 未來確認日期驗證：價格／營運／營業時間確認日期與來源取得日期不得晚於今天（Asia/Taipei）
--  2. 分類驗證：店家類型、料理風格、餐點種類必須存在於 private.tag_ref
--  3. 營業時間規則：同一天狀態一致、時段不重疊（含跨午夜與跨日）、24 小時或公休只能一列
--  4. 更新紀錄：updated_at／updated_via（Dashboard 直接修改會標為 dashboard；ETL 以 app.via='etl' 標記）與 change_log
-- 觸發函式皆為 SECURITY INVOKER（change_log 例外，見註解），固定 search_path，不授予 PUBLIC 執行權（migration 1 的預設權限）。
-- ============================================================================
begin;

-- ===== 1. 未來日期驗證 =====
create or replace function private.tg_validate_dates() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare
  v_today date := (now() at time zone 'Asia/Taipei')::date;
  j jsonb := to_jsonb(new);
  col text;
  v date;
begin
  foreach col in array case tg_table_name
      when 'restaurants'  then array['operation_confirmed_at', 'hours_confirmed_at']
      when 'menu_items'   then array['price_confirmed_at']
      when 'data_sources' then array['retrieved_on']
      else array[]::text[] end
  loop
    v := (j ->> col)::date;
    if v is not null and v > v_today then
      raise exception using errcode = 'check_violation',
        message = '確認日期不得晚於今天（Asia/Taipei）：' || tg_table_name || '.' || col || ' = ' || v::text || '，今天 = ' || v_today::text;
    end if;
  end loop;
  -- 價格與其確認日期必須成對：有價格就要有確認日期；沒有價格不應有確認日期
  if tg_table_name = 'menu_items' then
    if new.price_twd is not null and new.price_confirmed_at is null then
      raise exception using errcode = 'check_violation', message = '餐點 ' || coalesce(new.code, '?') || ' 有價格但沒有價格確認日期';
    end if;
    if new.price_twd is null and new.price_confirmed_at is not null then
      raise exception using errcode = 'check_violation', message = '餐點 ' || coalesce(new.code, '?') || ' 價格未確認時，價格確認日期必須留空';
    end if;
  end if;
  return new;
end
$$;

-- ===== 2. 分類驗證 =====
create or replace function private.tg_validate_tags() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare
  bad text;
begin
  if tg_table_name = 'restaurants' then
    select x into bad from unnest(new.store_types) x
     where not exists (select 1 from private.tag_ref t where t.kind = 'store_type' and t.name = x) limit 1;
    if bad is not null then raise exception using errcode = 'check_violation', message = '店家類型不在分類清單：' || bad; end if;
    select x into bad from unnest(new.cuisines) x
     where not exists (select 1 from private.tag_ref t where t.kind = 'cuisine' and t.name = x) limit 1;
    if bad is not null then raise exception using errcode = 'check_violation', message = '料理風格不在分類清單：' || bad; end if;
  elsif tg_table_name = 'menu_items' then
    select x into bad from unnest(new.dish_kinds) x
     where not exists (select 1 from private.tag_ref t where t.kind = 'dish_kind' and t.name = x) limit 1;
    if bad is not null then raise exception using errcode = 'check_violation', message = '餐點種類不在分類清單：' || bad; end if;
  end if;
  return new;
end
$$;

-- ===== 3. 營業時間規則 =====
create or replace function private.bh_start(t time) returns integer
language sql immutable set search_path = pg_catalog as $$ select (extract(hour from t) * 60 + extract(minute from t))::int $$;

create or replace function private.tg_business_hours_rules() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare
  v_prev smallint := ((new.weekday + 5) % 7) + 1;
  v_next smallint := (new.weekday % 7) + 1;
  s int; e int;
begin
  -- 同一天：狀態必須一致；公休、未確認、24 小時只能有一列
  if exists (select 1 from private.business_hours b
              where b.restaurant_id = new.restaurant_id and b.weekday = new.weekday
                and b.hours_id <> new.hours_id and b.day_status <> new.day_status) then
    raise exception using errcode = 'check_violation', message = '同一天的營業狀態必須一致（星期 ' || new.weekday::text || '）';
  end if;
  if exists (select 1 from private.business_hours b
              where b.restaurant_id = new.restaurant_id and b.weekday = new.weekday and b.hours_id <> new.hours_id
                and (new.day_status <> 'open' or new.is_24h or b.is_24h or b.day_status <> 'open')) then
    raise exception using errcode = 'check_violation', message = '公休、未確認或 24 小時營業的日子只能有一列（星期 ' || new.weekday::text || '）';
  end if;
  -- 缺時間或開始＝結束的列交給資料表 CHECK（bh_status_times）回報，這裡只檢查時間齊全的時段是否重疊
  if new.day_status = 'open' and not new.is_24h and new.open_time is not null and new.close_time is not null and new.open_time <> new.close_time then
    s := private.bh_start(new.open_time);
    e := private.bh_start(new.close_time);
    if e <= s then e := e + 1440; end if;   -- 跨午夜
    -- 與同一天、前一天跨午夜延伸、以及下一天的時段比較是否重疊
    if exists (
      select 1
      from private.business_hours b
      cross join lateral (select case when b.weekday = new.weekday then 0
                                      when b.weekday = v_prev then -1440
                                      when b.weekday = v_next then 1440 end as off) o
      cross join lateral (select private.bh_start(b.open_time) as bs, private.bh_start(b.close_time) as be) x
      where b.restaurant_id = new.restaurant_id and b.hours_id <> new.hours_id
        and b.day_status = 'open' and not b.is_24h and o.off is not null
        and numrange(x.bs + o.off, (case when x.be <= x.bs then x.be + 1440 else x.be end) + o.off, '[)') && numrange(s, e, '[)')
    ) then
      raise exception using errcode = 'check_violation',
        message = '營業時段重疊（星期 ' || new.weekday::text || '，' || new.open_time::text || '–' || new.close_time::text || '）';
    end if;
  end if;
  return new;
end
$$;

-- ===== 4. 更新紀錄 =====
-- 判斷是否「資料真的有變」時，忽略 updated_at／updated_via／etl_row_hash；內容沒變就不更動時間，避免 ETL 重跑造成假更新。
create or replace function private.tg_touch() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare
  v_via text := coalesce(nullif(current_setting('app.via', true), ''), 'dashboard');
begin
  if tg_op = 'INSERT' then
    new.updated_at := now();
    new.updated_via := v_via;
  elsif (to_jsonb(new) - 'updated_at' - 'updated_via' - 'etl_row_hash') = (to_jsonb(old) - 'updated_at' - 'updated_via' - 'etl_row_hash') then
    new.updated_at := old.updated_at;
    new.updated_via := old.updated_via;
  else
    new.updated_at := now();
    new.updated_via := v_via;
  end if;
  return new;
end
$$;

-- change_log 寫入以函式擁有者（執行 migration 的管理者）權限進行，讓 ETL 角色不需要直接取得 change_log 的寫入權；
-- 固定 search_path，所有物件皆以 schema 限定名稱引用。
create or replace function private.tg_changelog() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  v_pk  text := tg_argv[0];
  v_chg jsonb := '{}'::jsonb;
begin
  if tg_op = 'UPDATE' then
    select coalesce(jsonb_object_agg(n.key, jsonb_build_object('old', o.value, 'new', n.value)), '{}'::jsonb)
      into v_chg
      from jsonb_each(to_jsonb(new)) n
      join jsonb_each(to_jsonb(old)) o using (key)
     where n.value is distinct from o.value and n.key not in ('updated_at', 'updated_via', 'etl_row_hash');
    if v_chg = '{}'::jsonb then return new; end if;
  elsif tg_op = 'INSERT' then
    v_chg := v_row - 'updated_at' - 'updated_via' - 'etl_row_hash';
  else
    v_chg := v_row;
  end if;
  insert into private.change_log (table_name, record_id, row_code, op, via, changes)
  values (tg_table_name, v_row ->> v_pk, v_row ->> 'code', tg_op,
          coalesce(nullif(current_setting('app.via', true), ''), 'dashboard'), v_chg);
  return case when tg_op = 'DELETE' then old else new end;
end
$$;

-- ===== 掛載 trigger（BEFORE 依名稱字母順序：a 驗證日期、b 驗證分類、c 營業時間規則、z 更新時間）=====
drop trigger if exists a_validate_dates on private.restaurants;
create trigger a_validate_dates before insert or update on private.restaurants for each row execute function private.tg_validate_dates();
drop trigger if exists a_validate_dates on private.menu_items;
create trigger a_validate_dates before insert or update on private.menu_items for each row execute function private.tg_validate_dates();
drop trigger if exists a_validate_dates on private.data_sources;
create trigger a_validate_dates before insert or update on private.data_sources for each row execute function private.tg_validate_dates();

drop trigger if exists b_validate_tags on private.restaurants;
create trigger b_validate_tags before insert or update on private.restaurants for each row execute function private.tg_validate_tags();
drop trigger if exists b_validate_tags on private.menu_items;
create trigger b_validate_tags before insert or update on private.menu_items for each row execute function private.tg_validate_tags();

drop trigger if exists c_hours_rules on private.business_hours;
create trigger c_hours_rules before insert or update on private.business_hours for each row execute function private.tg_business_hours_rules();

drop trigger if exists z_touch on private.restaurants;
create trigger z_touch before insert or update on private.restaurants for each row execute function private.tg_touch();
drop trigger if exists z_touch on private.menu_items;
create trigger z_touch before insert or update on private.menu_items for each row execute function private.tg_touch();
drop trigger if exists z_touch on private.business_hours;
create trigger z_touch before insert or update on private.business_hours for each row execute function private.tg_touch();
drop trigger if exists z_touch on private.schedule_changes;
create trigger z_touch before insert or update on private.schedule_changes for each row execute function private.tg_touch();

drop trigger if exists zz_changelog on private.restaurants;
create trigger zz_changelog after insert or update or delete on private.restaurants for each row execute function private.tg_changelog('restaurant_id');
drop trigger if exists zz_changelog on private.menu_items;
create trigger zz_changelog after insert or update or delete on private.menu_items for each row execute function private.tg_changelog('item_id');
drop trigger if exists zz_changelog on private.business_hours;
create trigger zz_changelog after insert or update or delete on private.business_hours for each row execute function private.tg_changelog('hours_id');
drop trigger if exists zz_changelog on private.schedule_changes;
create trigger zz_changelog after insert or update or delete on private.schedule_changes for each row execute function private.tg_changelog('change_id');
drop trigger if exists zz_changelog on private.data_sources;
create trigger zz_changelog after insert or update or delete on private.data_sources for each row execute function private.tg_changelog('source_id');

commit;
