-- ============================================================================
-- 志學食光｜資料隔離「診斷」（唯讀；單一 SELECT；不修改任何資料）
-- 用途：verify_data_isolation.sql 出現「內部備註…出現在公開 view 文字」MISMATCH 時，找出是哪一筆。
-- 輸出：來源表、代碼（店家或資料來源）、公開 view、欄位、內部文字長度、遮蔽後的前綴、判定。
-- 不輸出完整內容：私人聯絡一律只顯示長度；其他內部文字只顯示前 3 個字元與長度。
-- 判定：
--   外洩            ＝ 內部文字完整出現在公開欄位 → 必須修正資料（先改 Excel 主檔，再用 ETL 更新）
--   名稱相同（不算） ＝ 自由備註整段剛好等於公開的店家／餐點名稱，沒有洩漏新資訊（與 verify_data_isolation.sql 的例外相同）
-- 沒有任何列＝沒有比對到。
-- ============================================================================
with secret_texts as (
  select 'admin_notes.note' as src, r.code, n.note as t
    from private.admin_notes n join private.restaurants r using (restaurant_id) where length(btrim(coalesce(n.note, ''))) >= 4
  union all select 'admin_notes.private_contact', r.code, n.private_contact
    from private.admin_notes n join private.restaurants r using (restaurant_id) where length(btrim(coalesce(n.private_contact, ''))) >= 4
  union all select 'data_sources.reference', s.code, s.reference from private.data_sources s where length(btrim(coalesce(s.reference, ''))) >= 4
  union all select 'data_sources.internal_note', s.code, s.internal_note from private.data_sources s where length(btrim(coalesce(s.internal_note, ''))) >= 4
),
public_cells as (
  select 'v_restaurants' as vw, e.key as col, e.value as val, v.code as row_code from api.v_restaurants v, jsonb_each_text(to_jsonb(v)) e
  union all select 'v_menu_items', e.key, e.value, v.code from api.v_menu_items v, jsonb_each_text(to_jsonb(v)) e
  union all select 'v_business_hours', e.key, e.value, null from api.v_business_hours v, jsonb_each_text(to_jsonb(v)) e
  union all select 'v_sources_public', e.key, e.value, null from api.v_sources_public v, jsonb_each_text(to_jsonb(v)) e
  union all select 'v_site_meta', e.key, e.value, null from api.v_site_meta v, jsonb_each_text(to_jsonb(v)) e
)
select s.src                                   as "來源表.欄位",
       s.code                                  as "代碼（店家或資料來源）",
       c.vw                                    as "公開 view",
       c.col                                   as "公開欄位",
       c.row_code                              as "公開列代碼",
       length(s.t)                             as "內部文字長度",
       case when s.src = 'admin_notes.private_contact' then '（私人聯絡，不顯示）' else left(s.t, 3) || '…' end as "前綴（遮蔽）",
       case when s.src in ('admin_notes.note', 'data_sources.internal_note')
                 and c.vw in ('v_restaurants', 'v_menu_items') and c.col = 'name' and btrim(c.val) = btrim(s.t)
            then '名稱相同（不算）' else '外洩' end as "判定"
from secret_texts s
join public_cells c on strpos(c.val, s.t) > 0
order by "判定" desc, s.src, s.code;
