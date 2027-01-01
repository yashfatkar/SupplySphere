"""Reads the data for a plan from the database. It never writes: people decide what to do with the advice."""

from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from psycopg import AsyncConnection

from .forecast import WEEKS, load, monday, reorder_point, weekly
from .mrp import Advice, Item, Need, Offer, Part, Supply, plan


async def read(conn: AsyncConnection, warehouse: str):
    async def rows(sql: str) -> list[dict]:
        return await (await conn.execute(sql, {"w": warehouse})).fetchall()

    items = []
    for r in await rows(
        """SELECT i.id::text, i.sku, i.name, i.unit, u.decimals, i.safety_stock, coalesce(o.lead_days, i.lead_days) AS lead_days,
             coalesce((SELECT sum(s.qty - s.reserved) FROM stock s JOIN batches b ON b.id = s.batch_id
               WHERE s.item_id = i.id AND s.warehouse_id = %(w)s AND b.status = 'released' AND (b.expires_on IS NULL OR b.expires_on > today())
             ), 0) AS on_hand,
             o.supplier_id::text, o.supplier, o.unit AS buy_unit, o.factor, o.min_qty, o.price
           FROM items i JOIN units u ON u.code = i.unit
           LEFT JOIN LATERAL (SELECT si.supplier_id, s.name AS supplier, si.unit, si.min_qty, si.price, s.lead_days, coalesce(iu.factor, 1) AS factor
             FROM supplier_items si JOIN suppliers s ON s.id = si.supplier_id AND s.active
             LEFT JOIN item_units iu ON iu.item_id = si.item_id AND iu.unit = si.unit
             WHERE si.item_id = i.id ORDER BY si.price / coalesce(iu.factor, 1), s.name LIMIT 1) o ON i.kind = 'raw'
           WHERE i.active ORDER BY i.sku"""
    ):
        offer = None
        if r["supplier_id"]:
            offer = Offer(**{k: r[k] for k in ("supplier_id", "supplier", "factor", "min_qty", "price")}, unit=r["buy_unit"])
        items.append(Item(**{k: r[k] for k in Item.model_fields if k in r}, offer=offer))
    known = {i.id for i in items}
    parts = [
        Part(**r)
        for r in await rows(
            """SELECT b.item_id::text AS parent_id, l.item_id::text, l.qty, l.scrap_percent
               FROM boms b JOIN bom_lines l ON l.bom_id = b.id WHERE b.status = 'active'"""
        )
        if r["parent_id"] in known and r["item_id"] in known
    ]
    needs = await rows(
        """SELECT l.item_id::text, l.qty, o.due_on AS on, o.code AS source
           FROM orders o JOIN order_lines l ON l.order_id = o.id WHERE o.warehouse_id = %(w)s AND o.status = 'open'
           UNION ALL
           SELECT m.item_id::text, m.needed - m.issued - coalesce(r.qty, 0), w.due_on - i.lead_days, w.code
           FROM work_orders w JOIN items i ON i.id = w.item_id JOIN work_materials m ON m.work_order_id = w.id
           LEFT JOIN (SELECT work_order_id, item_id, sum(qty) AS qty FROM reservations GROUP BY 1, 2) r
             ON r.work_order_id = w.id AND r.item_id = m.item_id
           WHERE w.warehouse_id = %(w)s AND w.status IN ('planned', 'released', 'in_progress') AND m.needed - m.issued - coalesce(r.qty, 0) > 0"""
    )
    supplies = await rows(
        """SELECT l.item_id::text, l.base_qty - l.received AS qty, coalesce(p.promised_on, p.expected_on) AS on, p.code AS source
           FROM purchase_orders p JOIN purchase_lines l ON l.purchase_order_id = p.id
           WHERE p.warehouse_id = %(w)s AND p.status IN ('waiting', 'approved', 'sent', 'confirmed', 'partly') AND l.base_qty > l.received
           UNION ALL
           SELECT item_id::text, qty - good - scrap, due_on, code FROM work_orders
           WHERE warehouse_id = %(w)s AND status IN ('planned', 'released', 'in_progress') AND qty > good + scrap"""
    )
    return items, parts, [Need(**n) for n in needs if n["item_id"] in known], [Supply(**s) for s in supplies if s["item_id"] in known]


async def advice(conn: AsyncConnection, warehouse: str, today: date) -> list[Advice]:
    return plan(*await read(conn, warehouse), today)


async def outlook(conn: AsyncConnection, warehouse: str, today: date) -> dict:
    """Forecast, reorder points and line load."""
    first = monday(today) - timedelta(weeks=WEEKS)
    args = {"w": warehouse, "first": first, "this_week": monday(today), "today": today}

    async def rows(sql: str) -> list[dict]:
        return await (await conn.execute(sql, args)).fetchall()

    sent: dict[str, list[Decimal]] = defaultdict(lambda: [Decimal(0)] * WEEKS)
    for r in await rows(
        """SELECT item_id::text, (((at AT TIME ZONE 'Asia/Kolkata')::date - %(first)s) / 7)::int AS week, -sum(qty) AS qty FROM stock_ledger
           WHERE reason = 'dispatch' AND warehouse_id = %(w)s AND (at AT TIME ZONE 'Asia/Kolkata')::date >= %(first)s
             AND (at AT TIME ZONE 'Asia/Kolkata')::date < %(this_week)s GROUP BY 1, 2"""
    ):
        sent[r["item_id"]][r["week"]] = r["qty"]
    forecast, reorder = [], []
    for r in await rows(
        """SELECT i.id::text, i.sku, i.name, i.kind, i.unit, i.safety_stock,
             coalesce((SELECT max(s.lead_days) FROM supplier_items si JOIN suppliers s ON s.id = si.supplier_id WHERE si.item_id = i.id), i.lead_days) AS lead_days,
             coalesce((SELECT -sum(l.qty) FROM stock_ledger l WHERE l.item_id = i.id AND l.warehouse_id = %(w)s AND l.reason IN ('issue', 'dispatch')
               AND l.at > now() - interval '56 days'), 0) / 56 AS per_day,
             coalesce((SELECT sum(s.qty - s.reserved) FROM stock s JOIN batches b ON b.id = s.batch_id
               WHERE s.item_id = i.id AND s.warehouse_id = %(w)s AND b.status = 'released'), 0) AS free,
             coalesce((SELECT sum(l.base_qty - l.received) FROM purchase_lines l JOIN purchase_orders p ON p.id = l.purchase_order_id
               WHERE l.item_id = i.id AND p.warehouse_id = %(w)s AND p.status IN ('waiting', 'approved', 'sent', 'confirmed', 'partly')), 0) AS on_order
           FROM items i WHERE i.active ORDER BY i.sku"""
    ):
        if r["kind"] == "finished":
            history = sent[r["id"]]
            forecast.append({"sku": r["sku"], "name": r["name"], "unit": r["unit"], "weeks": history, **weekly(history).model_dump()})
        if r["kind"] == "raw":
            point = reorder_point(r["per_day"], r["lead_days"], r["safety_stock"])
            reorder.append(
                {k: r[k] for k in ("sku", "name", "unit", "free", "on_order", "lead_days")}
                | {"per_day": r["per_day"].quantize(Decimal("0.01")), "reorder_point": point, "below": r["free"] + r["on_order"] < point}
            )
    lines = []
    work = defaultdict(list)
    for r in await rows(
        """SELECT w.line_id::text, w.due_on, (w.qty - w.good - w.scrap) * b.minutes AS minutes FROM work_orders w JOIN boms b ON b.id = w.bom_id
           WHERE w.warehouse_id = %(w)s AND w.status IN ('planned', 'released', 'in_progress') AND w.qty > w.good + w.scrap"""
    ):
        work[r["line_id"]].append((r["due_on"], r["minutes"]))
    for r in await rows("SELECT id::text, name, hours_per_day, days_per_week FROM lines WHERE warehouse_id = %(w)s ORDER BY name"):
        weeks = load(work[r["id"]], r["hours_per_day"], r["days_per_week"], today)
        lines.append({"id": r["id"], "name": r["name"], "hours_per_week": r["hours_per_day"] * r["days_per_week"], "weeks": weeks})
    return {"forecast": forecast, "reorder": reorder, "lines": lines}
