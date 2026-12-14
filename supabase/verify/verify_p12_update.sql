-- ============================================================================
-- 志學食光｜P12 營業時間與電話更新後驗證（唯讀；單一 SELECT；不修改任何資料）
-- 對象：志學店家資料_52家_P12_營業時間與電話更新版.xlsx 匯入之後（2026-12-15）。
-- 在 Supabase SQL Editor 貼上整段執行。預期：result 欄全部 OK（不符的列排在最上面）。
-- 公開店家 49、公開餐點 2763 必須不變；價格相關欄位不在此更新範圍。
-- ============================================================================
with v as (select * from api.v_restaurants),
days as (
  select r.code, h.weekday, h.day_status, count(*) as n_rows
  from api.v_business_hours h join v r on r.restaurant_id = h.restaurant_id
  group by r.code, h.weekday, h.day_status
),
known as (select code, count(distinct weekday) filter (where day_status <> 'unknown') as known_days, sum(n_rows) as rows_total from days group by code),
checks(name, ok, detail) as (
  values
  ('公開店家數 = 49', (select count(*) from v) = 49, (select count(*)::text from v)),
  ('公開餐點數 = 2763', (select count(*) from api.v_menu_items) = 2763, (select count(*)::text from api.v_menu_items)),
  ('R020／R048／R049 仍不公開', not exists (select 1 from v where code in ('R020','R048','R049')), ''),
  ('R015／R045／R050 七天都有已知營業時間',
     (select count(*) from known where code in ('R015','R045','R050') and known_days = 7) = 3,
     (select string_agg(code || ':' || known_days, ' ' order by code) from known where code in ('R015','R045','R050'))),
  ('R015 午晚分段共 13 列、R045／R050 各 7 列',
     (select rows_total from known where code = 'R015') = 13 and (select rows_total from known where code = 'R045') = 7 and (select rows_total from known where code = 'R050') = 7,
     (select string_agg(code || ':' || rows_total, ' ' order by code) from known where code in ('R015','R045','R050'))),
  ('R015 週六公休、R050 週四公休',
     exists (select 1 from days where code = 'R015' and weekday = 6 and day_status = 'closed')
     and exists (select 1 from days where code = 'R050' and weekday = 4 and day_status = 'closed'), ''),
  ('R015／R045／R050 營業時間確認日 2026-12-13，來源為 Google Maps 參考營業時間（未向店家確認）',
     (select count(*) from v join api.v_sources_public s on s.source_id = v.hours_source_id
       where v.code in ('R015','R045','R050') and v.hours_confirmed_at = date '2026-12-13'
         and s.public_label = 'Google Maps 營業時間（2026-12-13 查閱，未向店家確認）' and s.retrieved_on = date '2026-12-13') = 3, ''),
  ('R007 維持七天皆未取得，且沒有營業時間說明',
     (select known_days from known where code = 'R007') = 0 and (select hours_note is null from v where code = 'R007'), ''),
  ('R029／R043 整週待確認並有公開說明',
     (select count(*) from v join known k on k.code = v.code where v.code in ('R029','R043') and k.known_days = 0
        and v.hours_note = 'Google Maps 與店家菜單標示不一致，營業時間待確認') = 2, ''),
  ('R003 僅週三待確認，其餘六天保留原資料（週一二四五 16:00–19:30、週六日公休）',
     exists (select 1 from days where code = 'R003' and weekday = 3 and day_status = 'unknown')
     and (select known_days from known where code = 'R003') = 6
     and (select count(*) from api.v_business_hours h join v r on r.restaurant_id = h.restaurant_id
           where r.code = 'R003' and h.weekday in (1,2,4,5) and h.open_time = time '16:00' and h.close_time = time '19:30') = 4
     and (select count(*) from days where code = 'R003' and weekday in (6,7) and day_status = 'closed') = 2, ''),
  ('R003 有週三公開說明', (select hours_note like '週三：Google Maps 與店家菜單標示不一致%' from v where code = 'R003'), ''),
  ('6 家無法佐證的行動電話已取消公開（R003、R010、R011、R025、R028、R031）',
     (select count(*) from v where code in ('R003','R010','R011','R025','R028','R031') and phone is null) = 6,
     (select count(*)::text from v where code in ('R003','R010','R011','R025','R028','R031') and phone is not null)),
  ('其餘有電話的店家電話未被更動（R008、R013、R043、R047 仍公開）',
     (select count(*) from v where code in ('R008','R013','R043','R047') and phone is not null) = 4, ''),
  ('原電話保留在內部備註（不公開）',
     (select count(*) from private.admin_notes n join private.restaurants p on p.restaurant_id = n.restaurant_id
       where p.code in ('R003','R010','R011','R025','R028','R031') and n.note like '%暫停公開電話%') = 6, ''),
  ('新來源 S074 存在且屬於 Google Maps 營業時間',
     exists (select 1 from private.data_sources where code = 'S074' and public_label = 'Google Maps 營業時間（2026-12-13 查閱，未向店家確認）'), '')
)
select case when ok then 'OK' else 'FAIL' end as result, name, detail
from checks order by ok, name;
