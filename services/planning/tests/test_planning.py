import time
from datetime import date, timedelta
from decimal import Decimal as D

import pytest
from fastapi.testclient import TestClient

from app.forecast import load, monday, reorder_point, weekly
from app.main import app
from app.mrp import Item, Need, Offer, Part, Supply, plan, round_up

TODAY = date(2027, 1, 4)  # a Monday
client = TestClient(app)  # used without "with", so no database is needed


def item(sku, **more):
    return Item(id=sku, sku=sku, name=sku, unit="pc", **more)


def buy(sku, factor=1, min_qty=1, **more):
    return item(sku, offer=Offer(supplier_id="s", supplier="S", unit="box", factor=factor, min_qty=min_qty), **more)


def need(sku, qty, days=10):
    return Need(item_id=sku, qty=qty, on=TODAY + timedelta(days=days), source=f"order {sku}")


def coming(sku, qty, days):
    return Supply(item_id=sku, qty=qty, on=TODAY + timedelta(days=days), source="PO-1")


def short(advice):
    return [(a.action, a.sku, a.qty, (a.start_on - TODAY).days, a.late) for a in advice]


def test_nothing_to_do_when_the_stock_is_enough():
    assert plan([buy("BULB", on_hand=50, safety_stock=10)], [], [need("BULB", 40)], [], TODAY) == []


def test_goes_down_through_all_levels():
    items = [item("LAMP", lead_days=2), item("STAND", lead_days=3), buy("TUBE", lead_days=4)]
    parts = [Part(parent_id="LAMP", item_id="STAND", qty=1), Part(parent_id="STAND", item_id="TUBE", qty=2)]
    assert short(plan(items, parts, [need("LAMP", 100, 10)], [], TODAY)) == [
        ("buy", "TUBE", D(200), 1, False),
        ("make", "STAND", D(100), 5, False),
        ("make", "LAMP", D(100), 8, False),
    ]


def test_one_material_for_two_products_is_counted_together():
    items = [item("A"), item("B"), buy("BULB", on_hand=100)]
    parts = [Part(parent_id="A", item_id="BULB", qty=1), Part(parent_id="B", item_id="BULB", qty=2)]
    advice = plan(items, parts, [need("A", 80), need("B", 50)], [], TODAY)
    assert [a.qty for a in advice if a.sku == "BULB"] == [D(80)]  # 80 + 100 - 100


def test_scrap_and_rounding_always_go_up():
    items = [item("LAMP"), Item(id="PAINT", sku="PAINT", name="Paint", unit="l", decimals=3)]
    parts = [Part(parent_id="LAMP", item_id="PAINT", qty=D("0.05"), scrap_percent=10)]
    advice = plan(items, parts, [need("LAMP", 7)], [], TODAY)
    assert [(a.action, a.qty) for a in advice if a.sku == "PAINT"] == [("no_supplier", D("0.385"))]
    assert round_up(D("10.0001"), 0) == 11
    assert round_up(D("10"), 0) == 10


def test_buys_whole_boxes_and_the_minimum():
    [a] = plan([buy("BULB", factor=50, min_qty=3)], [], [need("BULB", 51)], [], TODAY)
    assert (a.qty, a.order_qty) == (150, 3)
    [a] = plan([buy("BULB", factor=50)], [], [need("BULB", 51)], [], TODAY)
    assert (a.qty, a.order_qty) == (100, 2)


def test_says_when_it_is_already_late():
    [a] = plan([buy("BULB", lead_days=14)], [], [need("BULB", 5, 10)], [], TODAY)
    assert (a.late, a.start_on) == (True, TODAY)


def test_brings_a_later_delivery_forward_before_it_buys_more():
    advice = plan([buy("BULB")], [], [need("BULB", 30, 5)], [coming("BULB", 20, 9)], TODAY)
    assert [(a.action, a.qty, a.source) for a in advice] == [("bring_forward", 20, "PO-1"), ("buy", 10, None)]
    assert plan([buy("BULB")], [], [need("BULB", 20, 9)], [coming("BULB", 20, 9)], TODAY) == []


def test_safety_stock_waits_for_a_delivery_that_is_coming():
    low = buy("BULB", on_hand=5, safety_stock=20)
    assert plan([low], [], [], [coming("BULB", 15, 9)], TODAY) == []
    assert short(plan([low], [], [], [], TODAY)) == [("buy", "BULB", 15, 0, False)]


def test_a_circle_is_an_error():
    parts = [Part(parent_id="A", item_id="B", qty=1), Part(parent_id="B", item_id="A", qty=1)]
    with pytest.raises(ValueError, match="circle: A, B"):
        plan([item("A"), item("B")], parts, [], [], TODAY)


def test_plans_a_large_catalogue_quickly():
    items = [item(f"P{i}") for i in range(500)] + [buy(f"R{i}") for i in range(1500)]
    parts = [Part(parent_id=f"P{i}", item_id=f"R{(i * 7 + k) % 1500}", qty=1) for i in range(500) for k in range(10)]
    needs = [need(f"P{i % 500}", 5, i % 60) for i in range(3000)]
    started = time.perf_counter()
    advice = plan(items, parts, needs, [], TODAY)
    assert sum(a.qty for a in advice if a.action == "make") == 15000
    assert sum(a.qty for a in advice if a.action == "buy") == 150000
    assert time.perf_counter() - started < 5


def test_forecast_is_an_average_with_its_own_error():
    f = weekly([D(v) for v in (10, 20, 10, 20, 10, 20, 10, 20)])
    assert (f.per_week, f.error) == (D("15.0"), D("5.4"))
    assert weekly([]).per_week == 0
    assert weekly([D(5)]).error is None


def test_reorder_point_and_line_load():
    assert reorder_point(D("2.5"), 10, D(20)) == D("45.0")
    weeks = load([(TODAY - timedelta(days=30), D(600)), (TODAY + timedelta(days=8), D(2880))], D(8), 6, TODAY)
    assert [(w["hours"], w["percent"]) for w in weeks[:3]] == [(10, 21), (48, 100), (0, 0)]
    assert monday(date(2027, 1, 10)) == TODAY


def test_needs_the_service_key_and_good_input():
    assert client.get("/plan?warehouse_id=x").status_code in (401, 422)
    assert client.get("/analytics").status_code == 401
