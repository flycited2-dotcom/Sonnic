import json
from uuid import uuid4

import httpx
import pytest

from apps.bridge.checkout import checkout, notification
from apps.bridge.contracts import DeepReading, ExtendedOutput
from apps.bridge.gateway import route_for
from apps.bridge.prompt import make_api_instructions
from apps.bridge.queue import BridgeError, Principal, Queue
from apps.bridge.xai_provider import output_schema
from test_dispatch import SITE, SERVICE, answer

ORIGIN = "https://example.org"
PID = "sandbox-1234"


@pytest.fixture
def job(tmp_path, monkeypatch):
    monkeypatch.setenv("YOOKASSA_TEST_SHOP_ID", "123")
    monkeypatch.setenv("YOOKASSA_TEST_SECRET_KEY", "test_mock_only")
    queue = Queue(tmp_path / "queue.sqlite")
    job = queue.enqueue(SITE, "blue-parrot-ru", uuid4())
    packet = queue.claim_next(SERVICE, uuid4())
    result = ExtendedOutput.model_validate(answer(packet).model_dump())
    result.outcome = "reflection"
    result.deep = DeepReading(connection="Private connection. " * 6, alternative="Other reading. " * 8, practice="Look again. " * 5)
    queue.submit_dispatch(SERVICE, result)
    return queue, job


def bank(ref, **changes):
    data = dict(id=PID, test=True, recipient={"account_id":"123"}, metadata={"order":ref},
                amount={"currency":"RUB","value":"139.00"}, paid=True, status="succeeded")
    return httpx.Response(200, json={**data, **changes})


def test_sbp_choice_survives_lost_creation(job):
    queue, jid = job
    requests = []
    def handle(req):
        requests.append((req.headers["Idempotence-Key"],json.loads(req.content)))
        if len(requests)==1:
            raise httpx.ReadTimeout("lost")
        return bank(requests[-1][0])
    transport = httpx.MockTransport(handle)
    with pytest.raises(BridgeError, match="payment_unverified"):
        checkout(queue,SITE,jid,ORIGIN,transport,method="sbp")
    checkout(queue,SITE,jid,ORIGIN,transport)
    assert requests[0]==requests[1]
    assert requests[0][1]["payment_method_data"]=={"type":"sbp"}


def test_one_order_owner_only_and_refund(job):
    queue, jid = job
    assert "Private" not in str(queue.snapshot_for_site(SITE, jid))
    assert "Private" not in str(queue.result_for_site(SITE, jid))
    refs = []
    def handler(req):
        if req.method == "POST":
            body = json.loads(req.content)
            assert jid not in str(body) and "dream" not in str(body)
            assert req.headers["Idempotence-Key"] == body["metadata"]["order"]
            refs.append(body["metadata"]["order"])
            if len(refs)==1:
                raise httpx.ReadTimeout("lost")
            return bank(refs[0], paid=False, status="pending", confirmation={"confirmation_url":"https://yoomoney.ru/test"})
        assert req.url.path.endswith(PID)
        return bank(refs[0])
    transport=httpx.MockTransport(handler)
    with pytest.raises(BridgeError, match="job_not_found"):
        checkout(queue, Principal("b","other",SITE.scopes), jid, ORIGIN, transport)
    with pytest.raises(BridgeError, match="payment_unverified"):
        checkout(queue, SITE, jid, ORIGIN, transport)
    assert checkout(queue,SITE,jid,ORIGIN,transport)["status"]=="pending"
    assert len(set(refs))==1
    assert "Private" not in str(queue.snapshot_for_site(SITE,jid))
    for _ in range(2):
        notification(queue,"payment.succeeded",PID,ORIGIN,transport)
    assert "Private" in str(queue.snapshot_for_site(SITE,jid))
    notification(queue,"refund.succeeded",PID,ORIGIN,httpx.MockTransport(
        lambda req:bank(refs[0], refunded_amount={"value":"139.00","currency":"RUB"})))
    assert "Private" not in str(queue.snapshot_for_site(SITE,jid))
    queue.delete(SITE,jid)
    with queue.db() as db:
        assert not db.execute("SELECT * FROM test_orders").fetchall()


@pytest.mark.parametrize("changes",[
    {"test":False},{"paid":False},{"amount":{"currency":"RUB","value":"1.00"}},
    {"amount":{"currency":"USD","value":"139.00"}},{"recipient":{"account_id":"234"}},
    {"metadata":{"order":"other"}},{"status":"pending","confirmation":{"confirmation_url":"https://example.com/"}},
])
def test_untrusted_payment_never_unlocks(job,changes):
    queue,jid=job
    with pytest.raises(BridgeError,match="payment_unverified"):
        checkout(queue,SITE,jid,ORIGIN,httpx.MockTransport(lambda req:bank(req.headers["Idempotence-Key"], **changes)))
    assert "Private" not in str(queue.snapshot_for_site(SITE,jid))


def test_disabled_and_opt_in_schema(job,monkeypatch):
    queue,jid=job
    monkeypatch.setenv("YOOKASSA_TEST_SECRET_KEY","live_do_not_use")
    with pytest.raises(BridgeError,match="sandbox_disabled"):
        checkout(queue,SITE,jid,ORIGIN)
    assert queue.snapshot_for_site(SITE,jid)["result"]["offer"]["mode"]=="preview"
    monkeypatch.delenv("SONNIC_DEEP_PREVIEW",raising=False)
    assert "deep" not in output_schema()["properties"]
    monkeypatch.setenv("SONNIC_DEEP_PREVIEW","true")
    assert "deep" in output_schema()["required"] and "top-level deep" in make_api_instructions()
    assert route_for("/api/v1/bridge/jobs/"+jid+"/checkout","POST")=="api"
    assert route_for("/api/v1/bridge/payments/notification","POST")=="api"
