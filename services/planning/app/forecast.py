"""A simple forecast, reorder points and the load of each production line.

Forecast      = average of the last 8 full weeks. It knows no seasons and no trend.
                "error" says how wrong the same method was before: for each of the last 4 weeks, the
                average of the weeks before it is compared with what really happened.
Reorder point = use per day x lead time + safety stock
Use per day   = everything issued or sent in the last 56 days / 56
Line load     = minutes of open work / minutes the line can run in that week
"""

from datetime import date, timedelta
from decimal import Decimal

from pydantic import BaseModel

WEEKS = 8
CHECK_WEEKS = 4


class Forecast(BaseModel):
    per_week: Decimal
    error: Decimal | None


def one_decimal(v: Decimal) -> Decimal:
    return v.quantize(Decimal("0.1"))


def weekly(history: list[Decimal]) -> Forecast:
    """history: one number for each week, the oldest first. Weeks without sales are 0."""
    last = history[-WEEKS:]
    if not last:
        return Forecast(per_week=Decimal(0), error=None)
    misses = []
    for i in range(max(2, len(last) - CHECK_WEEKS), len(last)):
        before = last[:i]
        misses.append(abs(last[i] - sum(before) / len(before)))
    return Forecast(per_week=one_decimal(sum(last) / len(last)), error=one_decimal(sum(misses) / len(misses)) if misses else None)


def reorder_point(per_day: Decimal, lead_days: int, safety: Decimal) -> Decimal:
    return one_decimal(per_day * lead_days + safety)


def monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def load(work: list[tuple[date, Decimal]], hours_per_day: Decimal, days_per_week: int, today: date, weeks: int = 6) -> list[dict]:
    """work: (due date, minutes). Late work is counted in this week."""
    first = monday(today)
    minutes = [Decimal(0)] * weeks
    for due, needed in work:
        week = max(0, (monday(due) - first).days // 7)
        if week < weeks:
            minutes[week] += needed
    can = hours_per_day * 60 * days_per_week
    return [{"week": first + timedelta(weeks=i), "hours": one_decimal(m / 60), "percent": round(m * 100 / can) if can else None} for i, m in enumerate(minutes)]
