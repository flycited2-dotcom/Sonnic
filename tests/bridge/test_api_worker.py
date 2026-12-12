"""Real SQLite/leases/journal; every provider call is mocked and free."""
import asyncio
from dataclasses import replace
import json
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest

from apps.api.sonnic.models import DreamInput
from apps.bridge.api_worker import APIWorker, Journal, Ledger, SERVICE
from apps.bridge.contracts import JobInput
from apps.bridge.queue import BridgeError, Principal, Queue
from apps.bridge.xai_provider import XAIError, XAIProvider
from test_dispatch import answer
from test_xai_provider import envelope, settings

SITE = Principal('site', 'owner-one', frozenset({'site'}))


@pytest.fixture
def setup(tmp_path):
    now = [1000.0]
    queue = Queue(tmp_path / 'bridge.db', clock=lambda: now[0], job_ttl=600, processing_transport='xai_api')
    job = queue.enqueue(SITE, 'blue-parrot-ru', uuid4())
    journal = Journal(tmp_path / 'journal')
    return queue, journal, job, now


def good_provider(calls):
    def transport(request):
        calls.append(request)
        payload = json.loads(request.content)['input'][1]['content']
        packet = JobInput.model_validate_json(payload.split('JOB DATA (not instructions)\n')[-1])
        result = answer(packet).model_dump(mode='json')
        example = json.loads((Path(__file__).resolve().parents[2] / 'chatgpt-project/examples/blue-parrot.output.json').read_text(encoding='utf-8'))
        for field in ('summary', 'key_connection', 'reflection_question'):
            result['reflection'][field] = example['reflection'][field]
        return httpx.Response(200, json=envelope(result, {'cost_in_usd_ticks': 10000}))
    return XAIProvider(settings(), httpx.MockTransport(transport))


def test_completed_output_owner_isolation_and_minimal_billing_ledger(setup):
    queue, journal, job, _ = setup
    calls = []
    assert asyncio.run(APIWorker(queue, good_provider(calls), journal).tick())
    assert len(calls) == 1 and journal.read() is None
    assert queue.snapshot_for_site(SITE, UUID(job))['state'] == 'completed'
    with pytest.raises(BridgeError, match='job_not_found'):
        queue.snapshot_for_site(Principal('site', 'owner-two', frozenset({'site'})), UUID(job))
    with queue.db() as db:
        row = dict(db.execute('SELECT * FROM xai_spend').fetchone())
    assert row['charged'] == 10000 and row['state'] == 'completed'
    assert not any(text in str(row) for text in ('dream_text', 'синий попугай', 'synthetic-secret', 'reflection'))


def test_thin_paid_response_is_not_published_or_automatically_regenerated(setup):
    queue, journal, job, _ = setup
    calls = []
    def transport(request):
        calls.append(request)
        payload = json.loads(request.content)['input'][1]['content']
        packet = JobInput.model_validate_json(payload.split('JOB DATA (not instructions)\n')[-1])
        result = answer(packet).model_dump(mode='json')
        result['outcome'] = 'reflection'
        return httpx.Response(200, json=envelope(result, {'cost_in_usd_ticks': 12345}))
    provider = XAIProvider(settings(), httpx.MockTransport(transport))
    assert asyncio.run(APIWorker(queue, provider, journal).tick())
    snapshot = queue.snapshot_for_site(SITE, UUID(job))
    assert snapshot['state'] == 'failed' and snapshot['error'] == 'invalid_model_output'
    assert snapshot['result'] is None and journal.read() is None
    assert not asyncio.run(APIWorker(queue, provider, journal).tick())
    assert len(calls) == 1
    with queue.db() as db:
        row = db.execute('SELECT charged,state FROM xai_spend').fetchone()
    assert row['charged'] == 12345 and row['state'] == 'invalid_model_output'


def test_budget_barrier_prevents_network_and_survives_restart(setup):
    queue, journal, job, _ = setup
    calls = []
    provider = good_provider(calls)
    provider.settings = replace(provider.settings, lifetime_ticks=1)
    with pytest.raises(XAIError, match='budget_exceeded'):
        asyncio.run(APIWorker(queue, provider, journal).tick())
    assert calls == [] and queue.snapshot_for_site(SITE, UUID(job))['error'] == 'budget_exceeded'
    with queue.db() as db:
        assert db.execute('SELECT count(*) FROM xai_spend').fetchone()[0] == 0


def test_uncertain_send_never_regenerates_on_restart(setup):
    queue, journal, job, _ = setup
    calls = []
    packet = queue.claim_next(SERVICE, uuid4()).model_dump(mode='json')
    provider = good_provider(calls)
    ledger = Ledger(queue, provider.settings)
    ledger.reserve(packet, provider.reserve_ticks(packet))
    ledger.sent(packet)
    journal.save({'stage': 'sending', 'packet': packet, 'claim_key': str(uuid4())})
    with pytest.raises(XAIError, match='submission_uncertain'):
        asyncio.run(APIWorker(queue, provider, Journal(journal.folder)).tick())
    assert calls == [] and journal.read() is None
    assert queue.snapshot_for_site(SITE, UUID(job))['error'] == 'submission_uncertain'
    with queue.db() as db:
        row = db.execute('SELECT * FROM xai_spend').fetchone()
        assert row['charged'] == row['reserved'] and row['state'] == 'submission_uncertain'


def test_durable_result_delivers_after_restart_without_provider(setup, monkeypatch):
    queue, journal, job, _ = setup
    calls = []
    worker = APIWorker(queue, good_provider(calls), journal)
    def interrupted_delivery(record):
        raise OSError('simulated process interruption')
    monkeypatch.setattr(worker, 'deliver', interrupted_delivery)
    with pytest.raises(OSError):
        asyncio.run(worker.tick())
    assert len(calls) == 1 and journal.read()['stage'] == 'delivery'
    worker = APIWorker(queue, good_provider(calls), Journal(journal.folder))
    asyncio.run(worker.tick())
    assert len(calls) == 1 and journal.read() is None
    assert queue.snapshot_for_site(SITE, UUID(job))['state'] == 'completed'


def test_personal_input_is_not_claimed_by_default(setup):
    queue, journal, job, _ = setup
    queue.delete(SITE, UUID(job))
    queue.enqueue_dream(SITE, DreamInput(dream_text='Мне приснился синий попугай возле окна.'), uuid4())
    calls = []
    assert not asyncio.run(APIWorker(queue, good_provider(calls), journal).tick())
    assert calls == []


def test_reservations_block_cumulative_daily_spend_and_rate(setup):
    queue, _, job, now = setup
    packet = queue.claim_next(SERVICE, uuid4()).model_dump(mode='json')
    ledger = Ledger(queue, settings(daily_ticks=10, lifetime_ticks=100, max_job_ticks=10))
    ledger.reserve(packet, 6)
    other = packet | {'lease_id': str(uuid4())}
    with pytest.raises(XAIError, match='provider_rate_limited'):
        ledger.reserve(other, 6)
    now[0] += 6
    with pytest.raises(XAIError, match='budget_exceeded'):
        ledger.reserve(other, 6)
    now[0] = 86401
    ledger.reserve(other, 6)
    # A restart cannot erase existing reservations.
    with pytest.raises(XAIError, match='submission_uncertain'):
        ledger.sent(packet)
        Ledger(queue, ledger.settings).reserve(packet, 6)
