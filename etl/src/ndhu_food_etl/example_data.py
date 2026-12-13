"""虛構範例資料（店家代碼以 X 開頭、來源名稱含「範例」）。日期相對於 today，讓範例檔隨時都在有效期限內。"""
from __future__ import annotations

from datetime import date, time, timedelta


def example_rows(today: date) -> dict[str, list[dict]]:
    d = lambda n: today - timedelta(days=n)  # noqa: E731
    t = time
    stores = [
        dict(code="X001", name="範例．小廚便當", address="花蓮縣壽豐鄉範例路 1 號", phone="03-8000001", lifecycle="營運中", store_types=["正餐"], cuisines=["台式"],
             operation_confirmed_at=d(10), hours_confirmed_at=d(10), source_code="S901", hours_note="寒暑假營業時間另行公告（範例）"),
        dict(code="X002", name="範例．清晨早餐店", address="花蓮縣壽豐鄉範例路 2 號", lifecycle="營運中", store_types=["早餐"], cuisines=["西式"],
             operation_confirmed_at=d(30), hours_confirmed_at=d(160), source_code="S901"),
        dict(code="X003", name="範例．夜貓滷味", address="花蓮縣壽豐鄉範例路 3 號", lifecycle="營運中", store_types=["小吃"], cuisines=["台式"],
             operation_confirmed_at=d(5), hours_confirmed_at=d(5), source_code="S902", schedule_alert=None),
        dict(code="X004", name="範例．籌備中冰品", address="花蓮縣壽豐鄉範例路 4 號", lifecycle="待確認", store_types=["飲料", "甜點"], source_code="S901",
             internal_note="尚未確認是否開幕（範例）"),
    ]
    menu = [
        dict(code="X001-M001", store_code="X001", name="滷肉飯便當", price=85, price_confirmed_at=d(10), role="主餐", is_meal="是", vegetarian="否", dish_kinds=["飯類"], source_code="S901"),
        dict(code="X001-M002", store_code="X001", name="素食便當", price=80, price_confirmed_at=d(10), role="主餐", is_meal="是", vegetarian="是", dish_kinds=["飯類"], source_code="S901"),
        dict(code="X001-M003", store_code="X001", name="紅茶", price=20, price_confirmed_at=d(10), role="飲料", is_meal="否", vegetarian="是", dish_kinds=["飲料"], source_code="S901"),
        dict(code="X002-M001", store_code="X002", name="火腿蛋吐司", price=45, price_confirmed_at=d(30), role="主餐", is_meal="是", vegetarian="否", dish_kinds=["吐司"]),
        dict(code="X002-M002", store_code="X002", name="季節限定套餐", description="價格尚未確認（範例）", role="套餐", is_meal="未確認"),
        dict(code="X003-M001", store_code="X003", name="綜合滷味", price=70, price_confirmed_at=d(5), role="主餐", is_meal="是", vegetarian="未確認", dish_kinds=["滷味"], spicy_level=2),
        dict(code="X003-M002", store_code="X003", name="炸物拼盤", price=60, price_confirmed_at=d(5), role="配菜", is_meal="否", dish_kinds=["炸物"]),
        dict(code="X004-M001", store_code="X004", name="芒果冰", price=90, price_confirmed_at=d(3), role="甜點", is_meal="否", dish_kinds=["甜點"]),
    ]
    hours: list[dict] = []
    for w in ["週一", "週二", "週三", "週四", "週五"]:   # X001：午晚兩段
        hours += [dict(store_code="X001", weekday=w, period_no=1, day_status="營業", open_time=t(11, 0), close_time=t(14, 0)),
                  dict(store_code="X001", weekday=w, period_no=2, day_status="營業", open_time=t(17, 0), close_time=t(20, 30))]
    hours += [dict(store_code="X001", weekday="週六", day_status="營業", open_time=t(11, 0), close_time=t(14, 0)),
              dict(store_code="X001", weekday="週日", day_status="固定公休")]
    for w in ["週一", "週二", "週三", "週四", "週五", "週六"]:   # X002：只填了 6 天（週日缺，示範 W002）
        hours.append(dict(store_code="X002", weekday=w, day_status="營業", open_time=t(6, 30), close_time=t(11, 0)))
    for w in ["週一", "週二", "週三", "週四", "週五", "週六", "週日"]:  # X003：跨午夜
        hours.append(dict(store_code="X003", weekday=w, day_status="營業", open_time=t(18, 0), close_time=t(2, 0)))
    changes = [dict(code="X001-C001", store_code="X001", start_date=today + timedelta(days=14), end_date=today + timedelta(days=21), note="期中考週提早於 19:00 打烊（範例）")]
    sources = [
        dict(code="S901", source_type="現場抄錄", public_label="現場菜單抄錄（範例）", retrieved_on=d(12), reference="範例：現場拍照", internal_note="虛構資料"),
        dict(code="S902", source_type="店家提供", public_label="店家提供（範例）", retrieved_on=d(6), internal_note="虛構資料"),
    ]
    return {"店家基本資料": stores, "菜單與價格": menu, "每週營業時間": hours, "臨時異動": changes, "資料來源與確認日期": sources}
