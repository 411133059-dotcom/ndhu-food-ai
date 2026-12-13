"""本機端對端驗證用的「模擬店家」資料（56 家，非真實；名稱含「模擬」會被 W900 擋在正式匯入之外，只有測試以 allow_example 繞過）。"""
from __future__ import annotations

from datetime import date, time, timedelta

TYPES = ["正餐", "早餐", "飲料", "甜點", "小吃"]
CUIS = ["台式", "中式", "日式", "韓式", "泰式", "越式", "西式"]
KINDS = ["飯類", "麵類", "水餃", "火鍋", "漢堡", "吐司", "炸物", "滷味", "湯品"]
DAYS = ["週一", "週二", "週三", "週四", "週五", "週六", "週日"]


def sim_rows(today: date, n: int = 56) -> dict[str, list[dict]]:
    d = lambda k: today - timedelta(days=k)  # noqa: E731
    stores, menu, hours, changes = [], [], [], []
    sources = [dict(code="S001", source_type="現場抄錄", public_label="模擬：現場菜單抄錄", retrieved_on=d(20)),
               dict(code="S002", source_type="店家提供", public_label="模擬：店家提供", retrieved_on=d(15))]
    for i in range(1, n + 1):
        c = f"R{i:03d}"
        t = TYPES[i % 5]
        life = "待確認" if i in (9, 10) else "營運中"
        stores.append(dict(code=c, name=f"模擬店家 {i:03d}", address=f"花蓮縣壽豐鄉模擬路 {i} 號", phone=f"03-80{i:05d}", lifecycle=life, store_types=[t],
                           cuisines=[CUIS[i % 7]], operation_confirmed_at=d(10 + i % 40), hours_confirmed_at=None if i in (3, 4, 6) else d(12 + i % 30),
                           source_code="S001" if i % 2 else "S002", schedule_alert="今日臨時公休（模擬）" if i == 5 else None,
                           internal_note=f"內部備註 {i}"))
        stale_price = i in (11, 12)           # 兩家所有價格都過期 → 不公開
        pdate = d(200) if stale_price else d(5 + i % 60)
        k = KINDS[i % len(KINDS)]
        menu.append(dict(code=f"{c}-M001", store_code=c, name=f"模擬主餐 A{i:03d}", price=50 + (i * 7) % 90, price_confirmed_at=pdate, role="主餐", is_meal="是",
                         vegetarian="是" if i % 6 == 0 else "否", dish_kinds=[k], source_code="S001"))
        menu.append(dict(code=f"{c}-M002", store_code=c, name=f"模擬主餐 B{i:03d}", price=70 + (i * 11) % 80, price_confirmed_at=pdate, role="套餐" if i % 4 == 0 else "主餐",
                         is_meal="是", vegetarian="否", dish_kinds=[KINDS[(i + 3) % len(KINDS)]]))
        menu.append(dict(code=f"{c}-M003", store_code=c, name=f"模擬飲料 {i:03d}", price=25 + i % 20, price_confirmed_at=pdate, role="飲料", is_meal="否", vegetarian="是", dish_kinds=["飲料"]))
        if i % 5 == 0:
            menu.append(dict(code=f"{c}-M004", store_code=c, name=f"模擬季節餐 {i:03d}", role="主餐", is_meal="未確認"))   # 價格未確認
        if i in (3, 4, 6):
            continue                                        # 這幾家沒有營業時間資料（營業狀態顯示未確認）
        for di, w in enumerate(DAYS):
            if i % 11 == 0 and w == "週日": hours.append(dict(store_code=c, weekday=w, day_status="固定公休")); continue
            if i % 11 == 0 and w == "週六": hours.append(dict(store_code=c, weekday=w, day_status="未確認")); continue
            if i % 7 == 0: hours.append(dict(store_code=c, weekday=w, day_status="營業", open_time=time(18, 0), close_time=time(2, 0))); continue   # 跨午夜
            if i % 5 == 0:
                hours += [dict(store_code=c, weekday=w, period_no=1, day_status="營業", open_time=time(11, 0), close_time=time(14, 0)),
                          dict(store_code=c, weekday=w, period_no=2, day_status="營業", open_time=time(17, 0), close_time=time(20, 30))]
                continue
            hours.append(dict(store_code=c, weekday=w, day_status="營業", open_time=time(6, 30) if t == "早餐" else time(10, 30), close_time=time(11, 30) if t == "早餐" else time(20, 0)))
        if i == 8:
            changes.append(dict(code=f"{c}-C001", store_code=c, start_date=today - timedelta(days=1), end_date=today + timedelta(days=3), note="期中考週提早打烊（模擬）"))
    return {"店家基本資料": stores, "菜單與價格": menu, "每週營業時間": hours, "臨時異動": changes, "資料來源與確認日期": sources}
