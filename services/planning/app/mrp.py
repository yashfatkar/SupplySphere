"""Material requirement planning (MRP): what to buy, what to make, and when.

This file only calculates. It gets plain data and gives plain data back, so it is easy to test.

For each item, from finished goods down to raw materials, the days are followed in order:

    stock + what arrives - what is needed

When the result falls below the safety stock:
  1. If something is already on its way but comes later, the advice is to bring it forward.
  2. Otherwise the advice is a new order, rounded up to what can really be bought or made.

A new order to make something creates a need for its materials, on the day the work must start.

Assumptions: the stock on hold is not counted, lead times are calendar days, a line can always take
the work (the capacity report checks that), and an order is made for each need, not for a longer time.
"""

from collections import defaultdict
from datetime import date, timedelta
from decimal import ROUND_CEILING, Decimal

from pydantic import BaseModel, Field

ZERO = Decimal(0)


class Offer(BaseModel):
    """The cheapest supplier of an item. "factor" says how many base units are in one purchase unit."""

    supplier_id: str
    supplier: str
    unit: str
    factor: Decimal = Field(gt=0)
    min_qty: Decimal = Decimal(1)
    price: Decimal = ZERO


class Item(BaseModel):
    id: str
    sku: str
    name: str
    unit: str
    decimals: int = Field(0, ge=0, le=3)
    on_hand: Decimal = ZERO
    safety_stock: Decimal = ZERO
    lead_days: int = Field(0, ge=0)
    offer: Offer | None = None


class Part(BaseModel):
    """One line of a bill of materials: how much of a material is in one piece of the product."""

    parent_id: str
    item_id: str
    qty: Decimal = Field(gt=0)
    scrap_percent: Decimal = ZERO


class Need(BaseModel):
    item_id: str
    qty: Decimal
    on: date
    source: str


class Supply(BaseModel):
    item_id: str
    qty: Decimal
    on: date
    source: str


class Advice(BaseModel):
    action: str  # buy, make, bring_forward, no_supplier
    item_id: str
    sku: str
    name: str
    unit: str
    qty: Decimal
    needed_on: date
    start_on: date
    late: bool
    reason: str
    source: str | None = None  # the order that should come earlier
    offer: Offer | None = None
    order_qty: Decimal | None = None  # in the unit of the supplier


def round_up(value: Decimal, decimals: int) -> Decimal:
    return value.quantize(Decimal(1).scaleb(-decimals), rounding=ROUND_CEILING)


def levels(items: dict[str, Item], parts: list[Part]) -> list[str]:
    """Every product comes before its materials. A circle (A needs B, B needs A) is an error."""
    children, parents = defaultdict(list), defaultdict(int)
    for p in parts:
        children[p.parent_id].append(p.item_id)
        parents[p.item_id] += 1
    ready = sorted((i for i in items if not parents[i]), key=lambda i: items[i].sku)
    order = []
    while ready:
        item = ready.pop()
        order.append(item)
        for child in children[item]:
            parents[child] -= 1
            if not parents[child]:
                ready.append(child)
    if len(order) < len(items):
        stuck = ", ".join(sorted(items[i].sku for i in set(items) - set(order)))
        raise ValueError(f"The bills of materials go in a circle: {stuck}")
    return order


def plan(items: list[Item], parts: list[Part], needs: list[Need], supplies: list[Supply], today: date) -> list[Advice]:
    by_id = {i.id: i for i in items}
    made_of = defaultdict(list)
    for p in parts:
        made_of[p.parent_id].append(p)
    wanted, coming = defaultdict(list), defaultdict(list)
    for n in needs:
        wanted[n.item_id].append((max(n.on, today), n.qty, n.source))
    for s in supplies:
        coming[s.item_id].append([max(s.on, today), s.qty, s.source])

    advice: list[Advice] = []
    for item_id in levels(by_id, parts):
        item = by_id[item_id]
        arrivals = sorted(coming[item_id])
        balance = item.on_hand
        days = sorted({today, *(d for d, _, _ in wanted[item_id]), *(a[0] for a in arrivals)})
        for day in days:
            balance += sum((a[1] for a in arrivals if a[0] == day), ZERO)
            todays = [(q, s) for d, q, s in wanted[item_id] if d == day]
            balance -= sum((q for q, _ in todays), ZERO)
            reason = ", ".join(dict.fromkeys(s for _, s in todays)) or "Safety stock"

            def tell(action: str, qty: Decimal, start: date, *, day=day, reason=reason, item=item, **more):
                advice.append(
                    Advice(
                        action=action,
                        item_id=item.id,
                        sku=item.sku,
                        name=item.name,
                        unit=item.unit,
                        qty=qty,
                        needed_on=day,
                        start_on=max(start, today),
                        late=start < today,
                        reason=reason[:200],
                        **more,
                    )  # fmt: skip
                )

            # Something later can help first.
            for a in arrivals:
                if balance >= item.safety_stock:
                    break
                # Safety stock alone is no reason to hurry a supplier.
                if a[0] > day and todays and balance < ZERO:
                    tell("bring_forward", a[1], day, source=a[2])
                    balance += a[1]
                    a[0], a[1] = day, ZERO
            later = sum((a[1] for a in arrivals if a[0] > day), ZERO)
            if balance < ZERO or balance + later < item.safety_stock:
                short = item.safety_stock - balance - (later if balance >= ZERO else ZERO)
                start = day - timedelta(days=item.lead_days)
                if made_of[item_id]:
                    qty = round_up(short, item.decimals)
                    tell("make", qty, start)
                    for p in made_of[item_id]:
                        need = round_up(qty * p.qty * (1 + p.scrap_percent / 100), by_id[p.item_id].decimals)
                        wanted[p.item_id].append((max(start, today), need, f"{item.sku} to make"))
                elif item.offer:
                    units = max(item.offer.min_qty, round_up(short / item.offer.factor, 0))
                    qty = units * item.offer.factor
                    tell("buy", qty, start, offer=item.offer, order_qty=units)
                else:
                    qty = round_up(short, item.decimals)
                    tell("no_supplier", qty, start)
                balance += qty
    return sorted(advice, key=lambda a: (a.start_on, not a.late, a.sku))
