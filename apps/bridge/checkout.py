"""Synthetic orders only. No live credentials, buyer data or real charges."""
import os
import re
from urllib.parse import urlsplit
from uuid import uuid4

import httpx

from .contracts import ExtendedOutput
from .queue import BridgeError

BASE = "https://api.yookassa.ru/v3/payments"
PRICE = "139.00"


def credentials():
    shop = os.getenv("YOOKASSA_TEST_SHOP_ID", "")
    secret = os.getenv("YOOKASSA_TEST_SECRET_KEY", "")
    if shop.isdigit() and secret.startswith("test_") and len(secret) > 10:
        return shop, secret
    return None


def offer(db, row, output):
    order = db.execute("SELECT status FROM test_orders WHERE job=?", (row["id"],)).fetchone()
    if not order and not credentials():
        return {"mode": "preview", "reading": output.deep.model_dump()}
    status = order["status"] if order else "available"
    data = {"mode": "sandbox", "status": status, "rub": int(PRICE.split(".")[0])}
    if status == "succeeded":
        data["reading"] = output.deep.model_dump()
    return data


def verify(data, order, shop):
    pid = data["id"]
    status = data["status"]
    if (not re.fullmatch(r"[a-zA-Z0-9-]{8,80}", pid)
            or (order["provider_id"] and pid != order["provider_id"])
            or data.get("test") is not True
            or data["recipient"]["account_id"] != shop
            or data["metadata"]["order"] != order["ref"]
            or data["amount"]["value"] != PRICE or data["amount"]["currency"] != "RUB"
            or status not in {"pending", "succeeded", "canceled"}
            or (status == "succeeded" and data.get("paid") is not True)):
        raise ValueError
    redirect = None
    if status == "pending":
        redirect = (data.get("confirmation") or {}).get("confirmation_url")
        if redirect:
            url = urlsplit(redirect)
            if url.scheme != "https" or url.netloc not in {"yoomoney.ru", "yookassa.ru"}:
                raise ValueError
    if status == "succeeded" and (data.get("refunded_amount") or {}).get("value", "0.00") != "0.00":
        status = "refunded"
    return pid, status, redirect


def reconcile(queue, order, origin, transport=None):
    auth = credentials()
    if not auth:
        raise BridgeError("sandbox_disabled")
    try:
        with httpx.Client(auth=auth, timeout=5, follow_redirects=False, trust_env=False, transport=transport) as client:
            if order["provider_id"]:
                response = client.get(BASE + "/" + order["provider_id"])
            else:
                # Replay a lost creation response only inside the provider's idempotency window.
                if queue.clock() - order["created"] >= 23 * 3600:
                    raise BridgeError("order_needs_review")
                response = client.post(BASE, headers={"Idempotence-Key": order["ref"]}, json={
                    "amount": {"value": PRICE, "currency": "RUB"}, "capture": True,
                    **({"payment_method_data": {"type":"sbp"}} if order["method"] == "sbp" else {}),
                    "confirmation": {"type": "redirect", "return_url": origin + "/bridge"},
                    "metadata": {"order": order["ref"]}, "description": "Sonnic · тестовый разбор"})
            response.raise_for_status()
            pid, status, redirect = verify(response.json(), order, auth[0])
    except (httpx.HTTPError, ValueError, TypeError, KeyError, AttributeError):
        raise BridgeError("payment_unverified") from None
    with queue.db() as db:
        current = db.execute("SELECT * FROM test_orders WHERE ref=?", (order["ref"],)).fetchone()
        if not current or current["provider_id"] not in (None, pid):
            raise BridgeError("order_not_found")
        if current["status"] in {"refunded", "canceled"} or (current["status"] == "succeeded" and status != "refunded"):
            return {"status": current["status"]}
        redirect = (redirect or current["redirect"]) if status == "pending" else None
        db.execute("UPDATE test_orders SET provider_id=?,status=?,redirect=? WHERE ref=?",
                   (pid, status, redirect, order["ref"]))
    return {"status": status, "redirect": redirect}


def checkout(queue, actor, job_id, origin, transport=None, method="checkout"):
    queue.require(actor, "site")
    if method not in ("checkout", "sbp"):
        raise BridgeError("invalid_payment_method")
    with queue.db() as db:
        job = queue.owned(db, actor, job_id)
        if (job["data_class"] != "synthetic" or job["state"] != "completed"
                or not ExtendedOutput.model_validate_json(job["output"]).deep or not credentials()):
            raise BridgeError("sandbox_disabled")
        db.execute("INSERT OR IGNORE INTO test_orders(job,ref,status,created,method) VALUES(?,?,'creating',?,?)",
                   (str(job_id), str(uuid4()), queue.clock(), method))
        order = db.execute("SELECT * FROM test_orders WHERE job=?", (str(job_id),)).fetchone()
    return reconcile(queue, order, origin, transport)


def notification(queue, event, payment, origin, transport=None):
    # The notification is only a signal. Get authoritative data using merchant credentials.
    with queue.db() as db:
        order = db.execute("SELECT * FROM test_orders WHERE provider_id=?", (payment,)).fetchone()
    if order and (order["status"] == "pending" or event == "refund.succeeded"):
        reconcile(queue, order, origin, transport)
