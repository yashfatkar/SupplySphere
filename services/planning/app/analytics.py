"""Numbers about suppliers, stock, production, deliveries and stopped lines.

On time     = the last goods came on or before the day that the supplier promised
Refused     = batches that failed the incoming check / all checked batches
Yield       = good pieces / (good + scrap)
Age         = days since a batch came into the stock
Fulfilment  = customer orders sent on or before the due date / all sent orders
Stopped     = hours a line stood still. A stop that is still open counts until now
"""

from psycopg import AsyncConnection


async def report(conn: AsyncConnection, days: int, warehouse: str | None) -> dict:
    async def rows(sql: str) -> list[dict]:
        return await (await conn.execute(sql, {"days": days, "w": warehouse})).fetchall()

    suppliers = await rows(
        """SELECT s.name, count(DISTINCT p.id)::int AS orders,
             round(100.0 * count(DISTINCT p.id) FILTER (WHERE d.last <= coalesce(p.promised_on, p.expected_on)) / count(DISTINCT p.id))::int AS on_time,
             round(avg(greatest(0, d.last - coalesce(p.promised_on, p.expected_on))), 1) AS days_late,
             (SELECT round(100.0 * count(*) FILTER (WHERE q.status = 'failed') / nullif(count(*), 0))::int
              FROM inspections q JOIN batches b ON b.id = q.batch_id JOIN receipts r ON r.id = b.receipt_id
              JOIN purchase_orders x ON x.id = r.purchase_order_id
              WHERE x.supplier_id = s.id AND q.status <> 'open' AND q.decided_at > now() - %(days)s * interval '1 day') AS refused
           FROM suppliers s JOIN purchase_orders p ON p.supplier_id = s.id AND p.status = 'received'
             AND (%(w)s::uuid IS NULL OR p.warehouse_id = %(w)s)
           JOIN LATERAL (SELECT max((at AT TIME ZONE 'Asia/Kolkata')::date) AS last FROM receipts r WHERE r.purchase_order_id = p.id) d ON TRUE
           WHERE d.last > today() - %(days)s GROUP BY s.id ORDER BY s.name"""
    )
    aging = await rows(
        """SELECT CASE WHEN age <= 30 THEN '0 to 30 days' WHEN age <= 60 THEN '31 to 60 days' WHEN age <= 90 THEN '61 to 90 days'
                       ELSE 'More than 90 days' END AS age, count(DISTINCT batch_id)::int AS batches, round(sum(value), 2) AS value
           FROM (SELECT s.batch_id, today() - b.created_at::date AS age, s.qty * i.cost AS value FROM stock s
                 JOIN batches b ON b.id = s.batch_id JOIN items i ON i.id = s.item_id
                 WHERE s.qty > 0 AND (%(w)s::uuid IS NULL OR s.warehouse_id = %(w)s)) x GROUP BY 1 ORDER BY 1"""
    )
    production = await rows(
        """SELECT i.sku, i.name, i.unit, sum(o.good) AS good, sum(o.scrap) AS scrap,
             round(100 * sum(o.good) / nullif(sum(o.good + o.scrap), 0), 1) AS yield
           FROM outputs o JOIN work_orders w ON w.id = o.work_order_id JOIN items i ON i.id = w.item_id
           WHERE o.at > now() - %(days)s * interval '1 day' AND (%(w)s::uuid IS NULL OR w.warehouse_id = %(w)s) GROUP BY i.id ORDER BY i.sku"""
    )
    [orders] = await rows(
        """SELECT count(*)::int AS sent, count(*) FILTER (WHERE (sent_at AT TIME ZONE 'Asia/Kolkata')::date <= due_on)::int AS on_time,
             round(100.0 * count(*) FILTER (WHERE (sent_at AT TIME ZONE 'Asia/Kolkata')::date <= due_on) / nullif(count(*), 0))::int AS percent
           FROM orders WHERE sent_at > now() - %(days)s * interval '1 day' AND (%(w)s::uuid IS NULL OR warehouse_id = %(w)s)"""
    )
    stops = await rows(
        """SELECT l.name AS line, d.reason, count(*)::int AS stops,
             round(sum(extract(epoch FROM coalesce(d.ended_at, now()) - d.started_at) / 3600)::numeric, 1) AS hours
           FROM downtimes d JOIN lines l ON l.id = d.line_id
           WHERE d.started_at > now() - %(days)s * interval '1 day' AND (%(w)s::uuid IS NULL OR l.warehouse_id = %(w)s)
           GROUP BY l.id, d.reason ORDER BY hours DESC"""
    )
    [now] = await rows(
        """SELECT (SELECT coalesce(round(sum(s.qty * i.cost), 2), 0) FROM stock s JOIN items i ON i.id = s.item_id
               WHERE %(w)s::uuid IS NULL OR s.warehouse_id = %(w)s) AS stock_value,
             (SELECT count(DISTINCT b.id)::int FROM batches b JOIN stock s ON s.batch_id = b.id AND s.qty > 0
               WHERE b.status = 'hold' AND (%(w)s::uuid IS NULL OR s.warehouse_id = %(w)s)) AS on_hold,
             (SELECT count(*)::int FROM work_orders WHERE status IN ('planned', 'released', 'in_progress')
               AND (%(w)s::uuid IS NULL OR warehouse_id = %(w)s)) AS open_work,
             (SELECT count(*)::int FROM orders WHERE status = 'open' AND due_on < today()
               AND (%(w)s::uuid IS NULL OR warehouse_id = %(w)s)) AS late_orders"""
    )
    return {"days": days, "now": now, "suppliers": suppliers, "aging": aging, "production": production, "orders": orders, "stops": stops}
