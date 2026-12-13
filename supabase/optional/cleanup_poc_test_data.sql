-- ============================================================================
-- 【選用，破壞性】清除 PoC-2 的假資料（T001～T007、TEST-／DECOY 開頭的來源、示範營業時間與備註）
-- 只在「要沿用 PoC 專案作為正式資料庫」時才需要；若改用全新的 Supabase 專案，完全不用執行。
-- 安全設計：整段在交易內，最後預設是 ROLLBACK，只預覽將刪除的筆數。確認筆數正確後，把最後一行的 rollback 改成 commit 再執行。
-- 只刪除「code 符合 T00x」的店家與其餐點／營業時間／備註，以及標籤明確為 TEST-／DECOY 的來源；不會碰真實資料。
-- ============================================================================
begin;
set local app.via = 'cleanup';

create temp table _poc_restaurants on commit drop as
  select restaurant_id from private.restaurants where code ~ '^T00[0-9]$';

select 'will delete: schedule_changes' as item, count(*) from private.schedule_changes where restaurant_id in (select restaurant_id from _poc_restaurants)
union all select 'will delete: menu_items', count(*) from private.menu_items where restaurant_id in (select restaurant_id from _poc_restaurants)
union all select 'will delete: business_hours', count(*) from private.business_hours where restaurant_id in (select restaurant_id from _poc_restaurants)
union all select 'will delete: admin_notes', count(*) from private.admin_notes where restaurant_id in (select restaurant_id from _poc_restaurants)
union all select 'will delete: restaurants', count(*) from _poc_restaurants
union all select 'will delete: data_sources', count(*) from private.data_sources where public_label like 'TEST-%' or public_label like 'DECOY%';

delete from private.schedule_changes where restaurant_id in (select restaurant_id from _poc_restaurants);
delete from private.menu_items       where restaurant_id in (select restaurant_id from _poc_restaurants);
delete from private.business_hours   where restaurant_id in (select restaurant_id from _poc_restaurants);
delete from private.admin_notes      where restaurant_id in (select restaurant_id from _poc_restaurants);
delete from private.restaurants      where restaurant_id in (select restaurant_id from _poc_restaurants);
delete from private.data_sources     where (public_label like 'TEST-%' or public_label like 'DECOY%')
                                       and not exists (select 1 from private.restaurants r where r.source_id = data_sources.source_id)
                                       and not exists (select 1 from private.menu_items m where m.source_id = data_sources.source_id);

rollback;   -- ← 確認上方預覽筆數無誤後，改成 commit; 再重新執行才會真的刪除
