#!/usr/bin/env python3
"""
Meera's Home Bakery Evening Planner (Bengaluru)
Rerunnable, deterministic pipeline:
  Step 1: messages.txt -> reviewable orders.json
  Step 2: pure deterministic Python pricing, discounts, delivery, capacity & dues
  Step 3: print + export 4 outputs to CSV & Excel (.xlsx):
          Order Table, Bills & Dues, Baking Plan, Replies
"""

from __future__ import annotations

import argparse
import copy
import csv
import datetime as dt
import json
import re
import zipfile
from collections import defaultdict
from html import escape
from pathlib import Path
from typing import Any

# ==============================================================================
# PRICES & BUSINESS RULES CONSTANTS
# ==============================================================================

PRICES: dict[str, int] = {
    "chocolate_truffle_cake_per_kg": 800,
    "red_velvet_cake_per_kg": 950,
    "eggless_surcharge_per_kg": 100,
    "brownie": 60,
    "cupcake_single": 50,
    "cupcake_box_6": 270,
    "cookie_jar": 350,
    "delivery_fee": 80,
}

RULES: dict[str, Any] = {
    "reference_date": "2026-12-16",  # Wed 16 Dec 2026
    "reference_datetime": "2026-12-16 18:30",
    "repeat_customers": {"anjali", "farhan", "kavya"},
    "repeat_discount_rate": 0.10,  # 10% off ITEMS only
    "free_delivery_threshold": 1500,  # Checked on discounted items total
    "min_notice_hours": 24,
    "max_cake_kg_per_day": 4.0,  # Exactly 4.0 kg allowed
    "cake_step_kg": 0.5,
    "earliest_valid_slot_text": "Thu 17 Dec evening (after 24h) or Fri 18 Dec",
}

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_MESSAGES_PATH = BASE_DIR / "messages.txt"
DEFAULT_ORDERS_JSON_PATH = BASE_DIR / "orders.json"
DEFAULT_OUTPUT_DIR = BASE_DIR / "outputs"


# ==============================================================================
# STEP 1: MESSAGE PARSING -> REVIEWABLE orders.json
# ==============================================================================


def _normalize_timestamp(time_str: str) -> str:
    """Normalize 'HH:MM' or 'YYYY-MM-DD HH:MM' to 'YYYY-MM-DD HH:MM' for chronological sorting."""
    s = (time_str or "").strip()
    if re.match(r"^\d{1,2}:\d{2}$", s):
        hh, mm = s.split(":")
        return f"{RULES['reference_date']} {int(hh):02d}:{mm}"
    return s


def load_messages(path: Path = DEFAULT_MESSAGES_PATH) -> list[dict[str, str]]:
    """Read messages from messages.txt (time | sender | text) or messages.csv."""
    if not path.exists():
        raise FileNotFoundError(f"Messages file not found: {path}")

    raw_text = path.read_text(encoding="utf-8").strip()
    if not raw_text:
        return []

    messages: list[dict[str, str]] = []
    if path.suffix.lower() == ".csv":
        with path.open("r", encoding="utf-8", newline="") as f:
            reader = csv.DictReader(f)
            for idx, row in enumerate(reader, start=1):
                time_val = _normalize_timestamp(row.get("time") or "")
                sender_val = (row.get("sender") or "").strip()
                text_val = (row.get("text") or "").strip()
                if sender_val and text_val:
                    messages.append(
                        {"id": f"msg_{idx:03d}", "time": time_val, "sender": sender_val, "text": text_val}
                    )
        return messages

    for idx, line in enumerate(raw_text.splitlines(), start=1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = [p.strip() for p in line.split("|", 2)]
        if len(parts) == 3:
            time_val, sender_val, text_val = _normalize_timestamp(parts[0]), parts[1], parts[2]
        else:
            m = re.match(r"^\[?(.*?)\]?\s+([^:]+):\s*(.+)$", line)
            if not m:
                raise ValueError(f"Cannot parse line {idx} in {path}: {line}")
            time_val = _normalize_timestamp(m.group(1).strip())
            sender_val = m.group(2).strip()
            text_val = m.group(3).strip()

        messages.append(
            {"id": f"msg_{idx:03d}", "time": time_val, "sender": sender_val, "text": text_val}
        )
    return messages


def _extract_date_and_time(text: str, msg_time: str) -> tuple[str | None, str | None]:
    """Extract ISO date (YYYY-MM-DD) and optional time-of-day string (HH:MM or label)."""
    lower = text.lower()
    ref_date = dt.date.fromisoformat(RULES["reference_date"])
    if msg_time:
        try:
            ref_date = dt.datetime.strptime(msg_time[:10], "%Y-%m-%d").date()
        except ValueError:
            pass

    parsed_date: str | None = None
    if re.search(r"\b(today|16\s*dec)\b", lower):
        parsed_date = "2026-12-16"
    elif re.search(r"\b(tomorrow|tmrw|thu|thursday|17\s*dec)\b", lower):
        parsed_date = (ref_date + dt.timedelta(days=1)).isoformat()
    elif re.search(r"\b(fri|friday|18\s*dec)\b", lower):
        parsed_date = "2026-12-18"
    elif re.search(r"\b(sat|saturday|19\s*dec)\b", lower):
        parsed_date = "2026-12-19"
    elif re.search(r"\b(sun|sunday|20\s*dec)\b", lower):
        parsed_date = "2026-12-20"
    else:
        iso_match = re.search(r"\b(2026-\d{2}-\d{2})\b", lower)
        if iso_match:
            parsed_date = iso_match.group(1)

    parsed_time: str | None = None
    time_match = re.search(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b", lower)
    if time_match:
        hour = int(time_match.group(1))
        minute = int(time_match.group(2) or 0)
        ampm = time_match.group(3)
        if ampm == "pm" and hour != 12:
            hour += 12
        elif ampm == "am" and hour == 12:
            hour = 0
        parsed_time = f"{hour:02d}:{minute:02d}"
    elif re.search(r"\b(\d{2}:\d{2})\b", lower):
        parsed_time = re.search(r"\b(\d{2}:\d{2})\b", lower).group(1)
    elif re.search(r"\b(morning|afternoon|evening|night)\b", lower):
        parsed_time = re.search(r"\b(morning|afternoon|evening|night)\b", lower).group(1)

    return parsed_date, parsed_time


def _extract_items(text: str) -> list[dict[str, Any]]:
    """Extract structured item list from message text (supports shorthand like 'choco truffle')."""
    lower = text.lower()
    items: list[dict[str, Any]] = []
    eggless = "y" if "eggless" in lower else "n"

    choc_match = re.search(
        r"(\d+(?:\.\d+)?)\s*kg\s+(?:eggless\s+)?(?:chocolate|choco|choc)\s+truffle(?:\s+cake)?",
        lower,
    )
    if choc_match:
        items.append(
            {
                "product": "chocolate_truffle_cake",
                "label": "Chocolate Truffle Cake",
                "quantity": float(choc_match.group(1)),
                "unit": "kg",
                "eggless": eggless,
            }
        )

    rv_match = re.search(
        r"(\d+(?:\.\d+)?)\s*kg\s+(?:eggless\s+)?red\s+velvet(?:\s+cake)?",
        lower,
    )
    if rv_match:
        items.append(
            {
                "product": "red_velvet_cake",
                "label": "Red Velvet Cake",
                "quantity": float(rv_match.group(1)),
                "unit": "kg",
                "eggless": eggless,
            }
        )

    brownie_match = re.search(r"(\d+)\s*brownies?\b", lower)
    if brownie_match:
        items.append(
            {
                "product": "brownie",
                "label": "Brownie",
                "quantity": int(brownie_match.group(1)),
                "unit": "pcs",
                "eggless": "n",
            }
        )

    cupcake_match = re.search(r"(\d+)\s*cupcakes?\b", lower)
    if cupcake_match:
        items.append(
            {
                "product": "cupcake",
                "label": "Cupcake",
                "quantity": int(cupcake_match.group(1)),
                "unit": "pcs",
                "eggless": "n",
            }
        )

    cookie_match = re.search(r"(\d+)\s*cookie\s*jars?\b", lower)
    if cookie_match:
        items.append(
            {
                "product": "cookie_jar",
                "label": "Cookie Jar",
                "quantity": int(cookie_match.group(1)),
                "unit": "jar",
                "eggless": "n",
            }
        )

    return items


def parse_single_message(msg: dict[str, str]) -> dict[str, Any]:
    """Parse one WhatsApp message into a reviewable structured record for orders.json."""
    text = msg["text"]
    lower = text.lower()
    sender = msg["sender"]
    msg_time = _normalize_timestamp(msg["time"])
    items = _extract_items(text)

    # 1a. Inferred full-amount payment ("Paid full amount")
    if re.search(r"\bpaid\s+(?:the\s+)?full\s*(?:amount)?\b|\bpaid\s+in\s+full\b", lower) and not items:
        return {
            "message_id": msg["id"],
            "timestamp": msg_time,
            "customer": sender,
            "message_type": "payment",
            "payment_mode": "full_inferred",
            "payment_amount": 0,
            "items": [],
            "quantity": None,
            "eggless": "n",
            "date": None,
            "time_of_day": None,
            "pickup_delivery": None,
            "area": None,
            "status": "PAYMENT",
            "notes": text,
        }

    # 1b. Numeric payment check (not an order)
    pay_match = re.search(r"\b(?:paid|sent|transferred|advance)\b.*?(?:rs\.?|inr|₹)?\s*(\d+)", lower)
    if not pay_match:
        pay_match = re.search(r"(?:rs\.?|inr|₹)?\s*(\d+)\s*(?:advance|paid)\b", lower)
    if pay_match and not items:
        return {
            "message_id": msg["id"],
            "timestamp": msg_time,
            "customer": sender,
            "message_type": "payment",
            "payment_mode": "explicit",
            "payment_amount": int(pay_match.group(1)),
            "items": [],
            "quantity": None,
            "eggless": "n",
            "date": None,
            "time_of_day": None,
            "pickup_delivery": None,
            "area": None,
            "status": "PAYMENT",
            "notes": text,
        }

    # 2. Cancellation check
    if re.search(r"\b(cancel|cancelled|canceled|drop my order)\b", lower):
        parsed_date, _ = _extract_date_and_time(text, msg_time)
        return {
            "message_id": msg["id"],
            "timestamp": msg_time,
            "customer": sender,
            "message_type": "cancellation",
            "payment_amount": 0,
            "items": [],
            "quantity": None,
            "eggless": "n",
            "date": parsed_date,
            "time_of_day": None,
            "pickup_delivery": None,
            "area": None,
            "status": "CANCELLED",
            "notes": text,
        }

    # 3. Quantity-only correction ("Can you make it 2 kg instead?")
    qty_override_match = re.search(r"(\d+(?:\.\d+)?)\s*kg\b", lower)
    if not items and qty_override_match and re.search(
        r"\b(make it|instead|change|update|actually)\b", lower
    ):
        override_kg = float(qty_override_match.group(1))
        parsed_date, parsed_time = _extract_date_and_time(text, msg_time)
        return {
            "message_id": msg["id"],
            "timestamp": msg_time,
            "customer": sender,
            "message_type": "correction",
            "override_cake_kg": override_kg,
            "payment_amount": 0,
            "items": [],
            "quantity": f"{override_kg:g} kg (update)",
            "eggless": "y" if "eggless" in lower else "n",
            "date": parsed_date,
            "time_of_day": parsed_time,
            "pickup_delivery": None,
            "area": None,
            "status": "PENDING_RULES",
            "notes": text,
        }

    # 4. Vague order check ("same as last time", "usual order")
    if re.search(r"\b(same as last time|usual|as before)\b", lower) and not items:
        parsed_date, parsed_time = _extract_date_and_time(text, msg_time)
        return {
            "message_id": msg["id"],
            "timestamp": msg_time,
            "customer": sender,
            "message_type": "vague",
            "payment_amount": 0,
            "items": [],
            "quantity": None,
            "eggless": "n",
            "date": parsed_date,
            "time_of_day": parsed_time,
            "pickup_delivery": None,
            "area": None,
            "status": "NEEDS_INFO",
            "notes": f"Vague order — no item details provided. Original: {text}",
        }

    # 5. Non-order question check
    if not items and ("?" in text or re.search(r"\b(do you|can you|available|price|menu|gluten|sugar)\b", lower)):
        return {
            "message_id": msg["id"],
            "timestamp": msg_time,
            "customer": sender,
            "message_type": "question",
            "payment_amount": 0,
            "items": [],
            "quantity": None,
            "eggless": "n",
            "date": None,
            "time_of_day": None,
            "pickup_delivery": None,
            "area": None,
            "status": "QUESTION",
            "notes": text,
        }

    # 6. Structured order or full correction
    is_correction = bool(re.search(r"\b(sorry|update|change|instead|make that|actually|correct)\b", lower))
    parsed_date, parsed_time = _extract_date_and_time(text, msg_time)

    pickup_delivery = None
    area = None
    if "delivery" in lower or "deliver" in lower:
        pickup_delivery = "delivery"
        area_match = re.search(
            r"(?:delivery(?:\s+to)?|deliver(?:\s+to)?)\s+([A-Za-z0-9\s]+?)(?:\.|,|!|$)",
            text,
            re.IGNORECASE,
        )
        if area_match:
            area = area_match.group(1).strip()
    elif "pickup" in lower or "pick up" in lower or "collect" in lower:
        pickup_delivery = "pickup"

    eggless = "y" if "eggless" in lower else "n"
    total_qty_summary = ", ".join(f"{it['quantity']} {it['unit']} {it['label']}" for it in items) if items else None

    return {
        "message_id": msg["id"],
        "timestamp": msg_time,
        "customer": sender,
        "message_type": "correction" if is_correction else "order",
        "payment_amount": 0,
        "items": items,
        "quantity": total_qty_summary,
        "eggless": eggless,
        "date": parsed_date,
        "time_of_day": parsed_time,
        "pickup_delivery": pickup_delivery,
        "area": area,
        "status": "PENDING_RULES" if items else "NEEDS_INFO",
        "notes": text,
    }


def parse_messages_to_orders_json(
    messages_path: Path = DEFAULT_MESSAGES_PATH,
    orders_json_path: Path = DEFAULT_ORDERS_JSON_PATH,
) -> dict[str, Any]:
    """Step 1: Parse messages file into reviewable orders.json."""
    messages = load_messages(messages_path)
    records = [parse_single_message(m) for m in messages]
    payload = {
        "reference_date": RULES["reference_date"],
        "reference_datetime": RULES["reference_datetime"],
        "source_file": messages_path.name,
        "records": records,
    }
    orders_json_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


def load_orders_json(orders_json_path: Path = DEFAULT_ORDERS_JSON_PATH) -> dict[str, Any]:
    """Load the reviewable orders.json file."""
    return json.loads(orders_json_path.read_text(encoding="utf-8"))


# ==============================================================================
# STEP 2: PURE DETERMINISTIC RULES (ONE FUNCTION PER RULE)
# ==============================================================================


def _order_signature(record: dict[str, Any]) -> tuple[Any, ...]:
    """Canonical signature to detect exact duplicate messages from the same customer."""
    items_sig = tuple(
        sorted(
            (
                it.get("product"),
                float(it.get("quantity", 0)),
                it.get("eggless", "n"),
            )
            for it in record.get("items", [])
        )
    )
    return (
        record.get("customer", "").strip().lower(),
        items_sig,
        record.get("date"),
        record.get("time_of_day"),
        record.get("pickup_delivery"),
        (record.get("area") or "").strip().lower(),
    )


def rule_resolve_messages(
    records: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, int], dict[str, dict[str, Any]], list[dict[str, Any]], list[str]]:
    """
    Message-handling rules:
      - Payments reduce customer due (supports explicit amounts & 'Paid full amount' inferred).
      - Non-order questions go to Replies only.
      - Duplicate order messages from same customer are counted ONCE.
      - Later correction (full or partial quantity-only) replaces earlier order from same customer.
      - Cancellation sets customer's matching order to CANCELLED (zero bill, zero baking).
      - Vague order marks NEEDS_INFO.
    """
    ordered_records = sorted(
        records,
        key=lambda r: (_normalize_timestamp(r.get("timestamp") or ""), r.get("message_id") or ""),
    )

    payments_by_customer: dict[str, int] = defaultdict(int)
    inferred_payments: dict[str, dict[str, Any]] = {}
    questions: list[dict[str, Any]] = []
    orders_list: list[dict[str, Any]] = []
    latest_order_idx_by_cust: dict[str, int] = {}
    audit_log: list[str] = []

    def _find_target_idx(cust_key: str, target_date: str | None) -> int | None:
        if target_date:
            for i in range(len(orders_list) - 1, -1, -1):
                o = orders_list[i]
                if o["customer"].strip().lower() == cust_key and o.get("date") == target_date:
                    return i
        return latest_order_idx_by_cust.get(cust_key)

    for rec in ordered_records:
        cust = rec["customer"].strip()
        cust_key = cust.lower()
        mtype = rec.get("message_type", "order")
        norm_ts = _normalize_timestamp(rec.get("timestamp") or "")

        if mtype == "payment":
            if rec.get("payment_mode") == "full_inferred":
                inferred_payments[cust_key] = {**rec, "timestamp": norm_ts}
                audit_log.append(f"Inferred full payment flagged for {cust}")
            else:
                amt = int(rec.get("payment_amount") or 0)
                payments_by_customer[cust_key] += amt
                audit_log.append(f"Payment recorded: {cust} paid Rs {amt}")
            continue

        if mtype == "question":
            questions.append(rec)
            audit_log.append(f"Question routed to Replies only: {cust}")
            continue

        if mtype == "cancellation":
            idx = _find_target_idx(cust_key, rec.get("date"))
            if idx is not None:
                orders_list[idx]["status"] = "CANCELLED"
                orders_list[idx]["rule_notes"].append(
                    f"Cancelled via {rec.get('message_id')} ({norm_ts})"
                )
                audit_log.append(f"Order cancelled for {cust}")
            else:
                orders_list.append(
                    {
                        **rec,
                        "timestamp": norm_ts,
                        "status": "CANCELLED",
                        "rule_notes": ["Cancellation received (no active prior order)"],
                    }
                )
                latest_order_idx_by_cust[cust_key] = len(orders_list) - 1
            continue

        # Partial quantity-only correction ("Can you make it 2 kg instead?")
        if mtype == "correction" and rec.get("override_cake_kg") is not None and not rec.get("items"):
            idx = _find_target_idx(cust_key, rec.get("date"))
            new_kg = float(rec["override_cake_kg"])
            if idx is not None and orders_list[idx].get("status") != "CANCELLED":
                prev = orders_list[idx]
                updated_items = copy.deepcopy(prev.get("items", []))
                updated_cake = False
                for it in updated_items:
                    if it.get("unit") == "kg":
                        it["quantity"] = new_kg
                        updated_cake = True
                        break
                if updated_cake:
                    prev["items"] = updated_items
                    prev["quantity"] = _format_items_summary(updated_items)
                    if rec.get("date"):
                        prev["date"] = rec["date"]
                    if rec.get("time_of_day"):
                        prev["time_of_day"] = rec["time_of_day"]
                    prev["timestamp"] = norm_ts
                    prev["rule_notes"].append(
                        f"Quantity updated to {new_kg:g} kg via {rec.get('message_id')} ({norm_ts})"
                    )
                    audit_log.append(f"Partial quantity correction applied for {cust}: {new_kg:g} kg")
                    continue
            # No prior order to update -> mark NEEDS_INFO
            orders_list.append(
                {
                    **rec,
                    "timestamp": norm_ts,
                    "status": "NEEDS_INFO",
                    "rule_notes": [
                        f"Correction ({new_kg:g} kg) received without an earlier order — confirm flavor, date & mode"
                    ],
                }
            )
            latest_order_idx_by_cust[cust_key] = len(orders_list) - 1
            audit_log.append(f"Orphan correction marked NEEDS_INFO: {cust}")
            continue

        if mtype == "vague" or (not rec.get("items") and rec.get("status") == "NEEDS_INFO"):
            orders_list.append(
                {
                    **rec,
                    "timestamp": norm_ts,
                    "status": "NEEDS_INFO",
                    "rule_notes": ["Vague request — missing item/quantity details"],
                }
            )
            latest_order_idx_by_cust[cust_key] = len(orders_list) - 1
            audit_log.append(f"Vague order marked NEEDS_INFO: {cust}")
            continue

        # Check exact duplicate across any existing order for this customer
        sig = _order_signature(rec)
        dup_found = False
        for existing in orders_list:
            if existing["customer"].strip().lower() == cust_key and existing.get("status") != "CANCELLED":
                if mtype != "correction" and _order_signature(existing) == sig:
                    existing["rule_notes"].append(
                        f"Duplicate message ignored ({rec.get('message_id')} at {norm_ts})"
                    )
                    audit_log.append(f"Duplicate ignored for {cust} ({rec.get('message_id')})")
                    dup_found = True
                    break
        if dup_found:
            continue

        # Full correction replaces matching date order or customer's latest active order
        if mtype == "correction":
            idx = _find_target_idx(cust_key, rec.get("date"))
            if idx is not None and orders_list[idx].get("status") != "CANCELLED":
                prev_id = orders_list[idx].get("message_id")
                note = f"Updated/corrected earlier message ({prev_id} -> {rec.get('message_id')})"
                orders_list[idx] = {
                    **rec,
                    "timestamp": norm_ts,
                    "status": "CONFIRMED",
                    "rule_notes": [note],
                }
                audit_log.append(f"Order corrected for {cust}: {note}")
                continue

        orders_list.append(
            {
                **rec,
                "timestamp": norm_ts,
                "status": "CONFIRMED",
                "rule_notes": [],
            }
        )
        latest_order_idx_by_cust[cust_key] = len(orders_list) - 1

    return orders_list, dict(payments_by_customer), inferred_payments, questions, audit_log


def rule_check_24h_notice(order: dict[str, Any]) -> dict[str, Any]:
    """
    24-hour notice rule:
      - No same-day orders (date <= reference_date -> REJECTED).
      - If explicit time is given and delta < 24h from message timestamp -> REJECTED.
      - If no pickup/delivery time or time-of-day is provided -> flag confirm_24h_flag = True.
    """
    if order["status"] in {"CANCELLED", "NEEDS_INFO", "ON_HOLD"}:
        order["confirm_24h_flag"] = False
        return order

    ref_date = dt.date.fromisoformat(RULES["reference_date"])
    order_date_str = order.get("date")

    if not order_date_str:
        order["status"] = "NEEDS_INFO"
        order["confirm_24h_flag"] = True
        order["rule_notes"].append("Missing delivery/pickup date — ask customer to confirm slot")
        return order

    order_date = dt.date.fromisoformat(order_date_str)
    if order_date <= ref_date:
        order["status"] = "REJECTED"
        order["confirm_24h_flag"] = False
        order["rule_notes"].append("Rejected: Same-day request violates 24-hour notice rule")
        return order

    time_of_day = order.get("time_of_day")
    if not time_of_day:
        order["confirm_24h_flag"] = True
        order["rule_notes"].append("FLAG: No pickup/delivery time given — confirm 24-hour notice rule")
        return order

    if re.match(r"^\d{2}:\d{2}$", str(time_of_day)) and order.get("timestamp"):
        try:
            msg_dt = dt.datetime.strptime(_normalize_timestamp(order["timestamp"]), "%Y-%m-%d %H:%M")
            slot_dt = dt.datetime.strptime(f"{order_date_str} {time_of_day}", "%Y-%m-%d %H:%M")
            hours_notice = (slot_dt - msg_dt).total_seconds() / 3600.0
            if hours_notice < RULES["min_notice_hours"]:
                order["status"] = "REJECTED"
                order["confirm_24h_flag"] = False
                order["rule_notes"].append(
                    f"Rejected: Only {hours_notice:.1f}h notice (< 24h minimum)"
                )
                return order
        except ValueError:
            pass

    order["confirm_24h_flag"] = False
    return order


def rule_validate_cake_steps(order: dict[str, Any]) -> list[str]:
    """Cakes must be sold in 0.5 kg steps."""
    errors: list[str] = []
    step = RULES["cake_step_kg"]
    for item in order.get("items", []):
        if item.get("unit") == "kg":
            qty = float(item["quantity"])
            if qty <= 0 or abs((qty / step) - round(qty / step)) > 1e-9:
                errors.append(f"Invalid cake weight {qty} kg for {item['label']} (must be 0.5 kg steps)")
    return errors


def rule_enforce_chronological_capacity(orders: list[dict[str, Any]]) -> dict[str, float]:
    """
    Process cake orders in message-time order per day.
    If accepting a cake order would push that day's confirmed cake weight over 4.0 kg:
      - Mark the order ON_HOLD ('On hold, capacity conflict')
      - Exclude it from revenue and the day's confirmed baking total
    Returns a map of date -> potential total kg (if held orders were also accepted).
    """
    confirmed_kg_by_day: dict[str, float] = defaultdict(float)
    potential_kg_by_day: dict[str, float] = defaultdict(float)

    chronological = sorted(
        orders,
        key=lambda o: (_normalize_timestamp(o.get("timestamp") or ""), o.get("message_id") or ""),
    )

    for order in chronological:
        if order["status"] != "CONFIRMED" or not order.get("date"):
            continue
        day = order["date"]
        cake_kg = sum(float(it["quantity"]) for it in order.get("items", []) if it.get("unit") == "kg")
        if cake_kg <= 0:
            continue

        potential_kg_by_day[day] = round(potential_kg_by_day[day] + cake_kg, 2)
        if round(confirmed_kg_by_day[day] + cake_kg, 2) > RULES["max_cake_kg_per_day"]:
            order["status"] = "ON_HOLD"
            order["confirm_24h_flag"] = False
            order["rule_notes"].append(
                f"On hold, capacity conflict: {confirmed_kg_by_day[day]:g} kg already booked on {day}; "
                f"+{cake_kg:g} kg exceeds {RULES['max_cake_kg_per_day']:g} kg limit"
            )
        else:
            confirmed_kg_by_day[day] = round(confirmed_kg_by_day[day] + cake_kg, 2)

    return dict(potential_kg_by_day)


def rule_price_cupcakes(count: int) -> tuple[int, str]:
    """Always pick the cheapest combination of boxes of 6 (Rs 270) + singles (Rs 50)."""
    if count <= 0:
        return 0, "0 cupcakes"
    boxes = count // 6
    singles = count % 6
    total = boxes * PRICES["cupcake_box_6"] + singles * PRICES["cupcake_single"]
    parts = []
    if boxes:
        parts.append(f"{boxes} box(es) of 6 @ Rs {PRICES['cupcake_box_6']}")
    if singles:
        parts.append(f"{singles} single(s) @ Rs {PRICES['cupcake_single']}")
    return total, " + ".join(parts)


def rule_price_items(order: dict[str, Any]) -> tuple[int, list[str]]:
    """Compute item subtotal and line-by-line breakdown. Non-confirmed orders cost Rs 0."""
    if order["status"] != "CONFIRMED":
        return 0, []

    subtotal = 0
    lines: list[str] = []

    for item in order.get("items", []):
        product = item["product"]
        qty = item["quantity"]
        eggless = item.get("eggless", "n") == "y"

        if product == "chocolate_truffle_cake":
            base = PRICES["chocolate_truffle_cake_per_kg"]
            surcharge = PRICES["eggless_surcharge_per_kg"] if eggless else 0
            cost = int(round(qty * (base + surcharge)))
            tag = f"eggless (+Rs {surcharge}/kg)" if eggless else "regular"
            lines.append(f"{qty:g} kg Chocolate Truffle Cake ({tag}) @ Rs {base + surcharge}/kg = Rs {cost}")
            subtotal += cost

        elif product == "red_velvet_cake":
            base = PRICES["red_velvet_cake_per_kg"]
            surcharge = PRICES["eggless_surcharge_per_kg"] if eggless else 0
            cost = int(round(qty * (base + surcharge)))
            tag = f"eggless (+Rs {surcharge}/kg)" if eggless else "regular"
            lines.append(f"{qty:g} kg Red Velvet Cake ({tag}) @ Rs {base + surcharge}/kg = Rs {cost}")
            subtotal += cost

        elif product == "brownie":
            cost = int(qty) * PRICES["brownie"]
            lines.append(f"{int(qty)} Brownie(s) @ Rs {PRICES['brownie']} = Rs {cost}")
            subtotal += cost

        elif product == "cupcake":
            cost, detail = rule_price_cupcakes(int(qty))
            lines.append(f"{int(qty)} Cupcake(s) ({detail}) = Rs {cost}")
            subtotal += cost

        elif product == "cookie_jar":
            cost = int(qty) * PRICES["cookie_jar"]
            lines.append(f"{int(qty)} Cookie Jar(s) @ Rs {PRICES['cookie_jar']} = Rs {cost}")
            subtotal += cost

    return subtotal, lines


def rule_apply_repeat_discount(customer: str, item_subtotal: int) -> tuple[int, bool]:
    """Repeat customers (Anjali, Farhan, Kavya) get 10% off ITEMS only."""
    is_repeat = customer.strip().lower() in RULES["repeat_customers"]
    if not is_repeat or item_subtotal <= 0:
        return 0, is_repeat
    discount = int(round(item_subtotal * RULES["repeat_discount_rate"]))
    return discount, True


def rule_calculate_delivery_fee(
    fulfillment: str | None, discounted_items_total: int, has_billable_order: bool
) -> int:
    """Delivery is Rs 80, FREE if items total AFTER discount >= Rs 1,500. Pickup is free."""
    if not has_billable_order or discounted_items_total <= 0:
        return 0
    if (fulfillment or "").lower() != "delivery":
        return 0
    if discounted_items_total >= RULES["free_delivery_threshold"]:
        return 0
    return PRICES["delivery_fee"]


def rule_calculate_dues(total: int, paid: int) -> int:
    """Compute remaining balance due after advance payments."""
    return total - paid


def rule_check_daily_capacity(
    orders: list[dict[str, Any]], potential_kg_by_day: dict[str, float] | None = None
) -> list[dict[str, Any]]:
    """
    Capacity rule: max 4 kg cake per day (4 kg is allowed).
    Only CONFIRMED orders count (Cancelled, Rejected, Needs Info, On Hold excluded).
    Brownies, cupcakes, and cookie jars do not count toward kg.
    """
    by_day: dict[str, dict[str, Any]] = {}
    potential_kg_by_day = potential_kg_by_day or {}

    for order in orders:
        if order["status"] != "CONFIRMED":
            continue
        day = order["date"]
        if day not in by_day:
            by_day[day] = {
                "date": day,
                "chocolate_truffle_kg": 0.0,
                "red_velvet_kg": 0.0,
                "total_cake_kg": 0.0,
                "potential_cake_kg": potential_kg_by_day.get(day, 0.0),
                "held_orders": [],
                "brownies": 0,
                "cupcakes": 0,
                "cookie_jars": 0,
                "capacity_limit_kg": RULES["max_cake_kg_per_day"],
                "remaining_kg": RULES["max_cake_kg_per_day"],
                "capacity_flag": "OK",
                "orders": [],
            }
        bucket = by_day[day]
        bucket["orders"].append(order["customer"])
        for item in order.get("items", []):
            p = item["product"]
            q = item["quantity"]
            if p == "chocolate_truffle_cake":
                bucket["chocolate_truffle_kg"] += float(q)
                bucket["total_cake_kg"] += float(q)
            elif p == "red_velvet_cake":
                bucket["red_velvet_kg"] += float(q)
                bucket["total_cake_kg"] += float(q)
            elif p == "brownie":
                bucket["brownies"] += int(q)
            elif p == "cupcake":
                bucket["cupcakes"] += int(q)
            elif p == "cookie_jar":
                bucket["cookie_jars"] += int(q)

    # Record held orders on each day for visibility
    for order in orders:
        if order["status"] == "ON_HOLD" and order.get("date") in by_day:
            by_day[order["date"]]["held_orders"].append(order["customer"])

    plan: list[dict[str, Any]] = []
    for day in sorted(by_day.keys()):
        b = by_day[day]
        b["chocolate_truffle_kg"] = round(b["chocolate_truffle_kg"], 2)
        b["red_velvet_kg"] = round(b["red_velvet_kg"], 2)
        b["total_cake_kg"] = round(b["total_cake_kg"], 2)
        b["potential_cake_kg"] = round(max(b["total_cake_kg"], b.get("potential_cake_kg", 0.0)), 2)
        b["remaining_kg"] = round(RULES["max_cake_kg_per_day"] - b["total_cake_kg"], 2)
        b["capacity_flag"] = "OK" if b["total_cake_kg"] <= RULES["max_cake_kg_per_day"] else "OVER"
        plan.append(b)
    return plan


def rule_draft_reply(
    entry: dict[str, Any], bill: dict[str, Any] | None = None
) -> dict[str, str]:
    """Draft a warm 1-2 line WhatsApp reply in Meera's voice."""
    customer = entry["customer"]
    status = entry.get("status", "")
    mtype = entry.get("message_type", "")

    if mtype == "question":
        return {
            "customer": customer,
            "category": "Question",
            "original_message": entry.get("notes", ""),
            "draft_reply": (
                f"Hi {customer}! I bake eggless cakes and brownies to order, though my kitchen isn't certified "
                f"gluten-free or sugar-free—let me know if eggless works for you and what date you're looking at!"
            ),
        }

    if status == "CANCELLED":
        return {
            "customer": customer,
            "category": "Cancelled",
            "original_message": entry.get("notes", ""),
            "draft_reply": (
                f"Hi {customer}, no worries at all! I've cancelled your order with zero charges—"
                f"hope to bake for you on your next celebration."
            ),
        }

    if status == "REJECTED":
        return {
            "customer": customer,
            "category": "Rejected (24h Rule)",
            "original_message": entry.get("notes", ""),
            "draft_reply": (
                f"Hi {customer}, so sorry I can't take same-day orders since everything is baked fresh with "
                f"24 hours' notice! Could I slot you in for {RULES['earliest_valid_slot_text']} instead?"
            ),
        }

    if status == "ON_HOLD":
        day_str = entry.get("date", "")
        alt_slot = "Fri 18 Dec" if day_str == "2026-12-17" else "Sat 19 Dec"
        return {
            "customer": customer,
            "category": "On Hold (Capacity Conflict)",
            "original_message": entry.get("notes", ""),
            "draft_reply": (
                f"Hi {customer}, I'm already at my 4 kg cake limit for {day_str}, so I've kept your request on hold "
                f"for now. Would {alt_slot} work for you instead?"
            ),
        }

    if status == "NEEDS_INFO":
        return {
            "customer": customer,
            "category": "Needs Info",
            "original_message": entry.get("notes", ""),
            "draft_reply": (
                f"Hi {customer}! Would love to bake for you—could you please confirm the cake/item, "
                f"weight (in 0.5 kg steps), eggless preference, date/time, and whether it's pickup or delivery?"
            ),
        }

    total = bill["total"] if bill else 0
    due = bill["due"] if bill else 0
    paid = bill["paid"] if bill else 0
    date_str = entry.get("date", "")
    time_str = entry.get("time_of_day")
    mode = entry.get("pickup_delivery") or "pickup"
    mode_phrase = f"delivery to {entry['area']}" if mode == "delivery" and entry.get("area") else mode

    if entry.get("confirm_24h_flag"):
        return {
            "customer": customer,
            "category": "Confirm Time (24h Check)",
            "original_message": entry.get("notes", ""),
            "draft_reply": (
                f"Hi {customer}! I've pencilled in your order for {date_str} ({mode_phrase}, total Rs {total}). "
                f"Could you share your preferred time so I can confirm it meets my 24-hour prep window?"
            ),
        }

    if bill and bill.get("payment_inferred"):
        pay_note = f"Thank you for sending the full payment (Rs {paid} noted—please confirm once received!)."
    elif paid > 0:
        pay_note = f"Received Rs {paid} advance, balance Rs {due} due."
    else:
        pay_note = f"Total is Rs {total}."

    return {
        "customer": customer,
        "category": "Confirmed",
        "original_message": entry.get("notes", ""),
        "draft_reply": (
            f"Hi {customer}! Your order for {date_str} at {time_str} ({mode_phrase}) is confirmed—looking forward to baking it! "
            f"{pay_note}"
        ),
    }


# ==============================================================================
# STEP 2 & 3: ORCHESTRATION & EXPORTS (CSV + XLSX)
# ==============================================================================


def _format_items_summary(items: list[dict[str, Any]]) -> str:
    if not items:
        return "—"
    parts = []
    for it in items:
        if it["unit"] == "kg":
            egg = " (Eggless)" if it.get("eggless") == "y" else ""
            parts.append(f"{it['quantity']:g} kg {it['label']}{egg}")
        else:
            parts.append(f"{int(it['quantity'])}x {it['label']}")
    return ", ".join(parts)


def _format_status_label(status: str, confirm_24h_flag: bool) -> str:
    mapping = {
        "CONFIRMED": "Confirmed",
        "CANCELLED": "Cancelled",
        "REJECTED": "Rejected",
        "NEEDS_INFO": "Needs info",
        "ON_HOLD": "On hold, capacity conflict",
    }
    label = mapping.get(status, status)
    if confirm_24h_flag and status == "CONFIRMED":
        return f"{label} (Verify 24h time)"
    return label


def run_pipeline(orders_payload: dict[str, Any], output_dir: Path = DEFAULT_OUTPUT_DIR) -> dict[str, Any]:
    """Run deterministic Step 2 calculations & Step 3 CSV/XLSX exports."""
    records = orders_payload.get("records", [])

    resolved_orders, payments_by_customer, inferred_payments, questions, audit_log = rule_resolve_messages(records)

    # First run 24h check & step validation on every order
    for order in resolved_orders:
        rule_check_24h_notice(order)
        step_errors = rule_validate_cake_steps(order)
        if step_errors:
            order["status"] = "NEEDS_INFO"
            order["rule_notes"].extend(step_errors)

    # Enforce daily 4.0 kg cake capacity in message-time order
    potential_kg_by_day = rule_enforce_chronological_capacity(resolved_orders)

    order_table: list[dict[str, Any]] = []
    bills_by_customer: dict[str, dict[str, Any]] = {}
    replies: list[dict[str, str]] = []

    for order in resolved_orders:
        subtotal, line_items = rule_price_items(order)
        discount, is_repeat = rule_apply_repeat_discount(order["customer"], subtotal)
        discounted_items = subtotal - discount
        has_billable = order["status"] == "CONFIRMED"
        delivery_fee = rule_calculate_delivery_fee(
            order.get("pickup_delivery"), discounted_items, has_billable
        )
        total = discounted_items + delivery_fee if has_billable else 0

        cust_key = order["customer"].strip().lower()
        explicit_paid = payments_by_customer.get(cust_key, 0)
        is_inferred_paid = cust_key in inferred_payments and total > 0

        fulfillment_str = order.get("pickup_delivery") or "—"
        if order.get("pickup_delivery") == "delivery" and order.get("area"):
            fulfillment_str = f"Delivery ({order['area']})"
        elif order.get("pickup_delivery") == "pickup":
            fulfillment_str = "Pickup"

        date_slot = order.get("date") or "—"
        if order.get("time_of_day"):
            date_slot = f"{date_slot} {order['time_of_day']}"

        status_label = _format_status_label(order["status"], order.get("confirm_24h_flag", False))

        if is_inferred_paid:
            order["rule_notes"].append(
                f"Payment inferred (full amount Rs {total}) — Meera to confirm receipt"
            )

        paid_for_order = total if is_inferred_paid else explicit_paid
        order_bill = {
            "customer": order["customer"],
            "is_repeat_customer": is_repeat,
            "status": status_label,
            "item_subtotal": subtotal,
            "discount": discount,
            "delivery_fee": delivery_fee,
            "total": total,
            "paid": paid_for_order,
            "payment_inferred": is_inferred_paid,
            "due": rule_calculate_dues(total, paid_for_order),
            "line_items": line_items,
        }

        reply_obj = rule_draft_reply(order, order_bill)

        order_table.append(
            {
                "customer": order["customer"],
                "is_repeat_customer": is_repeat,
                "items": _format_items_summary(order.get("items", [])),
                "raw_items": order.get("items", []),
                "date": date_slot,
                "raw_date": order.get("date"),
                "time_of_day": order.get("time_of_day"),
                "pickup_delivery": fulfillment_str,
                "area": order.get("area"),
                "status": status_label,
                "status_code": order["status"],
                "confirm_24h_flag": order.get("confirm_24h_flag", False),
                "payment_inferred": is_inferred_paid,
                "notes": " | ".join(order.get("rule_notes", [])) or order.get("notes", ""),
                "original_message": order.get("notes", ""),
                "pricing": {
                    "item_subtotal": subtotal,
                    "discount": discount,
                    "delivery_fee": delivery_fee,
                    "total": total,
                    "paid": paid_for_order,
                    "payment_inferred": is_inferred_paid,
                    "due": rule_calculate_dues(total, paid_for_order),
                    "line_items": line_items,
                },
                "draft_reply": reply_obj["draft_reply"],
            }
        )

        if cust_key not in bills_by_customer:
            bills_by_customer[cust_key] = order_bill
        else:
            existing = bills_by_customer[cust_key]
            existing["item_subtotal"] += subtotal
            existing["discount"] += discount
            existing["delivery_fee"] += delivery_fee
            existing["total"] += total
            if cust_key in inferred_payments and existing["total"] > 0:
                existing["paid"] = existing["total"]
                existing["payment_inferred"] = True
            existing["due"] = rule_calculate_dues(existing["total"], existing["paid"])
            existing["line_items"].extend(line_items)
            if order["status"] == "CONFIRMED":
                existing["status"] = status_label

        replies.append(reply_obj)

    for cust_key, paid in payments_by_customer.items():
        if cust_key not in bills_by_customer:
            bills_by_customer[cust_key] = {
                "customer": cust_key.title(),
                "is_repeat_customer": cust_key in RULES["repeat_customers"],
                "status": "Advance Only",
                "item_subtotal": 0,
                "discount": 0,
                "delivery_fee": 0,
                "total": 0,
                "paid": paid,
                "payment_inferred": False,
                "due": -paid,
                "line_items": [],
            }

    for cust_key, inf_rec in inferred_payments.items():
        if cust_key not in bills_by_customer:
            cust_name = inf_rec.get("customer", cust_key.title())
            bills_by_customer[cust_key] = {
                "customer": cust_name,
                "is_repeat_customer": cust_key in RULES["repeat_customers"],
                "status": "Payment Inferred (No Order)",
                "item_subtotal": 0,
                "discount": 0,
                "delivery_fee": 0,
                "total": 0,
                "paid": 0,
                "payment_inferred": True,
                "due": 0,
                "line_items": [],
            }
            replies.append(
                {
                    "customer": cust_name,
                    "category": "Confirm Payment",
                    "original_message": inf_rec.get("notes", ""),
                    "draft_reply": (
                        f"Hi {cust_name}, got your message about paying the full amount—could you share a screenshot "
                        f"or confirm which order this is for so I can update your balance?"
                    ),
                }
            )

    for q in questions:
        replies.append(rule_draft_reply(q, None))

    bills_list = list(bills_by_customer.values())
    totals = {
        "total_revenue": sum(b["total"] for b in bills_list),
        "total_paid": sum(b["paid"] for b in bills_list),
        "total_due": sum(b["due"] for b in bills_list),
    }

    baking_plan = rule_check_daily_capacity(resolved_orders, potential_kg_by_day)

    # Deterministic sales analytics for charts (Total Sales by Date & by Product)
    sales_by_date_map: dict[str, dict[str, Any]] = {}
    for row in order_table:
        if row["status_code"] != "CONFIRMED" or not row["raw_date"]:
            continue
        d = row["raw_date"]
        if d not in sales_by_date_map:
            sales_by_date_map[d] = {
                "date": d,
                "revenue": 0,
                "item_sales": 0,
                "delivery_fees": 0,
                "orders_count": 0,
            }
        bucket = sales_by_date_map[d]
        bucket["revenue"] += row["pricing"]["total"]
        bucket["item_sales"] += row["pricing"]["item_subtotal"] - row["pricing"]["discount"]
        bucket["delivery_fees"] += row["pricing"]["delivery_fee"]
        bucket["orders_count"] += 1

    sales_by_date = [sales_by_date_map[d] for d in sorted(sales_by_date_map.keys())]

    product_totals: dict[str, dict[str, Any]] = {
        "chocolate_truffle_cake": {"product": "Chocolate Truffle Cake", "gross_sales": 0, "qty": 0.0, "unit": "kg"},
        "red_velvet_cake": {"product": "Red Velvet Cake", "gross_sales": 0, "qty": 0.0, "unit": "kg"},
        "cupcake": {"product": "Cupcakes", "gross_sales": 0, "qty": 0, "unit": "pcs"},
        "brownie": {"product": "Brownies", "gross_sales": 0, "qty": 0, "unit": "pcs"},
        "cookie_jar": {"product": "Cookie Jars", "gross_sales": 0, "qty": 0, "unit": "jars"},
    }
    for order in resolved_orders:
        if order["status"] != "CONFIRMED":
            continue
        for it in order.get("items", []):
            p = it["product"]
            q = it["quantity"]
            egg = it.get("eggless", "n") == "y"
            if p == "chocolate_truffle_cake":
                rate = PRICES["chocolate_truffle_cake_per_kg"] + (PRICES["eggless_surcharge_per_kg"] if egg else 0)
                product_totals[p]["gross_sales"] += int(round(float(q) * rate))
                product_totals[p]["qty"] = round(float(product_totals[p]["qty"]) + float(q), 2)
            elif p == "red_velvet_cake":
                rate = PRICES["red_velvet_cake_per_kg"] + (PRICES["eggless_surcharge_per_kg"] if egg else 0)
                product_totals[p]["gross_sales"] += int(round(float(q) * rate))
                product_totals[p]["qty"] = round(float(product_totals[p]["qty"]) + float(q), 2)
            elif p == "cupcake":
                cost, _ = rule_price_cupcakes(int(q))
                product_totals[p]["gross_sales"] += cost
                product_totals[p]["qty"] += int(q)
            elif p == "brownie":
                product_totals[p]["gross_sales"] += int(q) * PRICES["brownie"]
                product_totals[p]["qty"] += int(q)
            elif p == "cookie_jar":
                product_totals[p]["gross_sales"] += int(q) * PRICES["cookie_jar"]
                product_totals[p]["qty"] += int(q)

    sales_by_product = sorted(
        [v for v in product_totals.values() if v["gross_sales"] > 0],
        key=lambda x: x["gross_sales"],
        reverse=True,
    )

    status_counts = {
        "confirmed": sum(1 for r in order_table if r["status_code"] == "CONFIRMED" and not r["confirm_24h_flag"]),
        "verify_24h": sum(1 for r in order_table if r["status_code"] == "CONFIRMED" and r["confirm_24h_flag"]),
        "on_hold": sum(1 for r in order_table if r["status_code"] == "ON_HOLD"),
        "needs_info": sum(1 for r in order_table if r["status_code"] == "NEEDS_INFO"),
        "cancelled": sum(1 for r in order_table if r["status_code"] == "CANCELLED"),
        "rejected": sum(1 for r in order_table if r["status_code"] == "REJECTED"),
    }

    result = {
        "reference_date": orders_payload.get("reference_date", RULES["reference_date"]),
        "order_table": order_table,
        "bills_and_dues": bills_list,
        "bill_totals": totals,
        "baking_plan": baking_plan,
        "replies": replies,
        "sales_analytics": {
            "sales_by_date": sales_by_date,
            "sales_by_product": sales_by_product,
            "status_counts": status_counts,
        },
        "audit_log": audit_log,
    }

    export_outputs_to_csv(result, output_dir)
    export_outputs_to_xlsx(result, output_dir / "meera_bakery_plan.xlsx")
    return result


def export_outputs_to_csv(result: dict[str, Any], output_dir: Path = DEFAULT_OUTPUT_DIR) -> None:
    """Step 3: Export all 4 outputs to Excel-ready CSV files."""
    output_dir.mkdir(parents=True, exist_ok=True)

    with (output_dir / "order_table.csv").open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["Customer", "Items", "Date", "Pickup/Delivery", "Status", "Notes"])
        for row in result["order_table"]:
            writer.writerow(
                [row["customer"], row["items"], row["date"], row["pickup_delivery"], row["status"], row["notes"]]
            )

    with (output_dir / "bills_and_dues.csv").open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["Customer", "Status", "Item Subtotal", "Discount", "Delivery Fee", "Total", "Paid", "Payment Note", "Due"])
        for b in result["bills_and_dues"]:
            pay_note = "Inferred (confirm)" if b.get("payment_inferred") else ("Paid" if b["paid"] > 0 else "")
            writer.writerow(
                [
                    b["customer"],
                    b["status"],
                    b["item_subtotal"],
                    b["discount"],
                    b["delivery_fee"],
                    b["total"],
                    b["paid"],
                    pay_note,
                    b["due"],
                ]
            )
        t = result["bill_totals"]
        writer.writerow(["TOTALS", "", "", "", "", t["total_revenue"], t["total_paid"], "", t["total_due"]])

    with (output_dir / "baking_plan.csv").open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(
            [
                "Date",
                "Chocolate Truffle (kg)",
                "Red Velvet (kg)",
                "Total Cake (kg)",
                "Potential If Held Accepted (kg)",
                "Limit (kg)",
                "Remaining (kg)",
                "Capacity Flag",
                "Brownies",
                "Cupcakes",
                "Cookie Jars",
            ]
        )
        for day in result["baking_plan"]:
            writer.writerow(
                [
                    day["date"],
                    day["chocolate_truffle_kg"],
                    day["red_velvet_kg"],
                    day["total_cake_kg"],
                    day.get("potential_cake_kg", day["total_cake_kg"]),
                    day["capacity_limit_kg"],
                    day["remaining_kg"],
                    day["capacity_flag"],
                    day["brownies"],
                    day["cupcakes"],
                    day["cookie_jars"],
                ]
            )

    with (output_dir / "replies.csv").open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["Customer", "Category", "Original Message", "Draft Reply"])
        for r in result["replies"]:
            writer.writerow([r["customer"], r["category"], r["original_message"], r["draft_reply"]])


def _col_letter(idx: int) -> str:
    res = ""
    while idx > 0:
        idx, rem = divmod(idx - 1, 26)
        res = chr(65 + rem) + res
    return res


def _build_sheet_xml(rows: list[list[Any]]) -> str:
    lines = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>',
    ]
    for r_idx, row in enumerate(rows, start=1):
        lines.append(f'<row r="{r_idx}">')
        for c_idx, val in enumerate(row, start=1):
            ref = f"{_col_letter(c_idx)}{r_idx}"
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                lines.append(f'<c r="{ref}"><v>{val}</v></c>')
            else:
                text = escape(str(val if val is not None else ""))
                lines.append(f'<c r="{ref}" t="inlineStr"><is><t>{text}</t></is></c>')
        lines.append("</row>")
    lines.append("</sheetData></worksheet>")
    return "".join(lines)


def export_outputs_to_xlsx(result: dict[str, Any], xlsx_path: Path) -> None:
    """Zero-dependency pure-Python Excel (.xlsx) workbook with 4 worksheets."""
    xlsx_path.parent.mkdir(parents=True, exist_ok=True)
    t = result["bill_totals"]

    sheets: list[tuple[str, list[list[Any]]]] = [
        (
            "Order Table",
            [["Customer", "Items", "Date", "Pickup/Delivery", "Status", "Notes"]]
            + [
                [r["customer"], r["items"], r["date"], r["pickup_delivery"], r["status"], r["notes"]]
                for r in result["order_table"]
            ],
        ),
        (
            "Bills & Dues",
            [["Customer", "Status", "Item Subtotal", "Discount", "Delivery Fee", "Total", "Paid", "Payment Note", "Due"]]
            + [
                [
                    b["customer"],
                    b["status"],
                    b["item_subtotal"],
                    b["discount"],
                    b["delivery_fee"],
                    b["total"],
                    b["paid"],
                    "Inferred (confirm)" if b.get("payment_inferred") else ("Paid" if b["paid"] > 0 else ""),
                    b["due"],
                ]
                for b in result["bills_and_dues"]
            ]
            + [["TOTALS", "", "", "", "", t["total_revenue"], t["total_paid"], "", t["total_due"]]],
        ),
        (
            "Baking Plan",
            [
                [
                    "Date",
                    "Chocolate Truffle (kg)",
                    "Red Velvet (kg)",
                    "Total Cake (kg)",
                    "Potential If Held Accepted (kg)",
                    "Limit (kg)",
                    "Remaining (kg)",
                    "Capacity Flag",
                    "Brownies",
                    "Cupcakes",
                    "Cookie Jars",
                ]
            ]
            + [
                [
                    d["date"],
                    d["chocolate_truffle_kg"],
                    d["red_velvet_kg"],
                    d["total_cake_kg"],
                    d.get("potential_cake_kg", d["total_cake_kg"]),
                    d["capacity_limit_kg"],
                    d["remaining_kg"],
                    d["capacity_flag"],
                    d["brownies"],
                    d["cupcakes"],
                    d["cookie_jars"],
                ]
                for d in result["baking_plan"]
            ],
        ),
        (
            "Replies",
            [["Customer", "Category", "Original Message", "Draft Reply"]]
            + [[r["customer"], r["category"], r["original_message"], r["draft_reply"]] for r in result["replies"]],
        ),
    ]

    content_types_overrides = "".join(
        f'<Override PartName="/xl/worksheets/sheet{i}.xml" '
        f'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        for i in range(1, len(sheets) + 1)
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        f"{content_types_overrides}"
        "</Types>"
    )
    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="xl/workbook.xml"/>'
        "</Relationships>"
    )
    sheet_tags = "".join(
        f'<sheet name="{escape(name)}" sheetId="{i}" r:id="rId{i}"/>'
        for i, (name, _) in enumerate(sheets, start=1)
    )
    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f"<sheets>{sheet_tags}</sheets>"
        "</workbook>"
    )
    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + "".join(
            f'<Relationship Id="rId{i}" '
            f'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
            f'Target="worksheets/sheet{i}.xml"/>'
            for i in range(1, len(sheets) + 1)
        )
        + "</Relationships>"
    )

    with zipfile.ZipFile(xlsx_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        for i, (_, rows) in enumerate(sheets, start=1):
            zf.writestr(f"xl/worksheets/sheet{i}.xml", _build_sheet_xml(rows))


# ==============================================================================
# CONSOLE PRINTING & HAND-VERIFICATION TEST SECTION
# ==============================================================================


def print_full_report(result: dict[str, Any]) -> None:
    """Print all 4 outputs cleanly to stdout."""
    print("=" * 88)
    print(f"MEERA'S HOME BAKERY — EVENING PLAN (Reference Date: {result['reference_date']})")
    print("=" * 88)

    print("\n1. ORDER TABLE")
    print("-" * 88)
    print(f"{'Customer':<10} | {'Items':<34} | {'Date/Slot':<16} | {'Mode':<22} | {'Status'}")
    print("-" * 88)
    for r in result["order_table"]:
        print(
            f"{r['customer']:<10} | {r['items'][:34]:<34} | {r['date'][:16]:<16} | "
            f"{r['pickup_delivery'][:22]:<22} | {r['status']}"
        )

    print("\n2. BILLS & DUES (Rs)")
    print("-" * 88)
    print(
        f"{'Customer':<10} | {'Status':<26} | {'Subtotal':>8} | {'Discount':>8} | "
        f"{'Delivery':>8} | {'Total':>7} | {'Paid':>6} | {'Due':>7}"
    )
    print("-" * 88)
    for b in result["bills_and_dues"]:
        paid_str = f"{b['paid']}*" if b.get("payment_inferred") else f"{b['paid']}"
        print(
            f"{b['customer']:<10} | {b['status'][:26]:<26} | {b['item_subtotal']:>8} | "
            f"{b['discount']:>8} | {b['delivery_fee']:>8} | {b['total']:>7} | "
            f"{paid_str:>6} | {b['due']:>7}"
        )
    t = result["bill_totals"]
    print("-" * 88)
    print(
        f"TOTAL REVENUE: Rs {t['total_revenue']}   |   "
        f"TOTAL PAID: Rs {t['total_paid']}   |   TOTAL DUE: Rs {t['total_due']}"
    )

    print("\n3. BAKING PLAN")
    print("-" * 88)
    for d in result["baking_plan"]:
        held_note = (
            f" ({d['potential_cake_kg']} kg if held orders accepted)"
            if d.get("potential_cake_kg", d["total_cake_kg"]) > d["total_cake_kg"]
            else ""
        )
        print(
            f"{d['date']} -> Choc Truffle: {d['chocolate_truffle_kg']} kg, "
            f"Red Velvet: {d['red_velvet_kg']} kg | "
            f"Cake Used: {d['total_cake_kg']} / {d['capacity_limit_kg']} kg{held_note} "
            f"(Remaining: {d['remaining_kg']} kg) [{d['capacity_flag']}] | "
            f"Brownies: {d['brownies']}, Cupcakes: {d['cupcakes']}, Cookie Jars: {d['cookie_jars']}"
        )

    print("\n4. REPLIES")
    print("-" * 88)
    for rep in result["replies"]:
        print(f"[{rep['customer']} — {rep['category']}]")
        print(f"  {rep['draft_reply']}")


def run_verification_tests(result: dict[str, Any]) -> None:
    """Short test section printing each customer's bill line by line + verifying capacity-hold & inferred-payment rules."""
    print("\n" + "=" * 88)
    print("HAND-VERIFICATION BILL BREAKDOWN & ASSERTIONS")
    print("=" * 88)

    for b in result["bills_and_dues"]:
        repeat_tag = " [Repeat Customer: 10% off items]" if b["is_repeat_customer"] else ""
        inf_tag = " [Payment inferred — confirm]" if b.get("payment_inferred") else ""
        print(f"\nCustomer: {b['customer']} ({b['status']}){repeat_tag}{inf_tag}")
        if not b["line_items"]:
            print("  Items: Rs 0 (No billable items)")
        else:
            for line in b["line_items"]:
                print(f"  + {line}")
        print(f"  = Item Subtotal : Rs {b['item_subtotal']}")
        print(f"  - 10% Discount  : Rs {b['discount']}")
        print(f"  + Delivery Fee  : Rs {b['delivery_fee']}")
        print(f"  = Order Total   : Rs {b['total']}")
        print(f"  - Advance Paid  : Rs {b['paid']}")
        print(f"  = Balance Due   : Rs {b['due']}")

    # Unit checks for cupcake optimization
    assert rule_price_cupcakes(12)[0] == 540, "12 cupcakes must be 2 boxes = 540"
    assert rule_price_cupcakes(10)[0] == 470, "10 cupcakes must be 1 box + 4 singles = 470"

    # Dedicated deterministic test for partial correction (Imran 2 kg), inferred full payment (Rohit),
    # and Thursday 4.0 kg chronological capacity hold (Neha held -> 5.0 kg if accepted).
    import tempfile

    synthetic = {
        "reference_date": "2026-12-16",
        "records": [
            parse_single_message({"id": "s1", "time": "2026-12-16 14:00", "sender": "Imran", "text": "1 kg red velvet cake tomorrow 6pm pickup"}),
            parse_single_message({"id": "s2", "time": "2026-12-16 14:15", "sender": "Anjali", "text": "1 kg chocolate truffle cake (eggless) tomorrow 7pm pickup"}),
            parse_single_message({"id": "s3", "time": "2026-12-16 14:30", "sender": "Anjali", "text": "Paid 1000 advance"}),
            parse_single_message({"id": "s4", "time": "2026-12-16 15:00", "sender": "Rohit", "text": "1 kg red velvet cake tomorrow 6pm, delivery to Indiranagar"}),
            parse_single_message({"id": "s5", "time": "17:00", "sender": "Imran", "text": "Can you make it 2 kg instead?"}),
            parse_single_message({"id": "s6", "time": "17:20", "sender": "Neha", "text": "1 kg choco truffle tomorrow pls, delivery JP Nagar"}),
            parse_single_message({"id": "s7", "time": "17:45", "sender": "Rohit", "text": "Paid full amount"}),
        ],
    }
    with tempfile.TemporaryDirectory() as tmpdir:
        sim = run_pipeline(synthetic, Path(tmpdir))
    sim_bills = {b["customer"].lower(): b for b in sim["bills_and_dues"]}
    assert sim_bills["imran"]["total"] == 1900, f"Imran 2kg RV pickup must be 1900, got {sim_bills['imran']['total']}"
    assert sim_bills["rohit"]["payment_inferred"] is True
    assert sim_bills["rohit"]["paid"] == sim_bills["rohit"]["total"] and sim_bills["rohit"]["due"] == 0
    assert sim_bills["neha"]["status"] == "On hold, capacity conflict"
    assert sim_bills["neha"]["total"] == 0
    thu_sim = next(d for d in sim["baking_plan"] if d["date"] == "2026-12-17")
    assert thu_sim["total_cake_kg"] == 4.0 and thu_sim["potential_cake_kg"] == 5.0
    print("\n[ALL ASSERTIONS PASSED]")


def main() -> None:
    parser = argparse.ArgumentParser(description="Meera's Home Bakery Evening Planner")
    parser.add_argument("--messages", type=Path, default=DEFAULT_MESSAGES_PATH, help="Path to messages.txt or .csv")
    parser.add_argument("--orders", type=Path, default=DEFAULT_ORDERS_JSON_PATH, help="Path to orders.json")
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR, help="Directory for CSV/XLSX outputs")
    parser.add_argument("--from-orders", action="store_true", help="Skip Step 1 and run Step 2+3 from existing orders.json")
    parser.add_argument("--json", action="store_true", help="Print JSON summary instead of text report")
    parser.add_argument("--test", action="store_true", help="Run line-by-line bill verification test section")
    args = parser.parse_args()

    if args.from_orders and args.orders.exists():
        orders_payload = load_orders_json(args.orders)
    else:
        orders_payload = parse_messages_to_orders_json(args.messages, args.orders)

    result = run_pipeline(orders_payload, args.output_dir)

    if args.json:
        print(json.dumps({"orders_payload": orders_payload, "result": result}, indent=2))
        return

    print_full_report(result)
    if args.test:
        run_verification_tests(result)


if __name__ == "__main__":
    main()
