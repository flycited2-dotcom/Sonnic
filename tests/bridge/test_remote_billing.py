"""Remote dispatcher authority and persistent server billing; no paid calls."""
from dataclasses import replace
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest

from apps.api.sonnic.main import create_app
from apps.bridge.dispatch import DispatchSettings, server_budget_settings
from apps.bridge.queue import Principal
from apps.bridge.xai_provider import XAIProvider

TOKEN = 'test-xai-remote-worker-' + 'x' * 40
OLD = 'test-browser-worker-' + 'b' * 40
AUTH = {'Authorization': 'Bearer ' + TOKEN}
SITE = Principal('site', 'owner', frozenset({'site'}))
SETTINGS = DispatchSettings(OLD, True, False, 'xai_api', TOKEN)


def reserve_body(packet):
    settings = server_budget_settings()
    return {key: packet[key] for key in ('job_id', 'lease_id', 'attempt')} | {
        'upper_ticks': XAIProvider(settings).reserve_ticks(packet), 'model': settings.model,
        'max_output_tokens': settings.max_output_tokens}


def claim(session, queue):
    queue.enqueue(SITE, 'blue-parrot-ru', uuid4())
    response = session.post('/api/v1/bridge/worker/claim', headers=AUTH,
                            json={'claim_key': str(uuid4())})
    assert response.status_code == 200
    return response.json()['job']


@pytest.fixture
def client(tmp_path, monkeypatch):
    for name in ('XAI_DAILY_BUDGET_USD', 'XAI_LIFETIME_BUDGET_USD', 'XAI_MAX_JOB_USD',
                 'XAI_MAX_OUTPUT_TOKENS', 'XAI_INPUT_USD_PER_MILLION', 'XAI_OUTPUT_USD_PER_MILLION', 'XAI_MODEL'):
        monkeypatch.delenv(name, raising=False)
    app = create_app(str(tmp_path / 'site.db'), mode='disabled', dispatch_settings=SETTINGS)
    with TestClient(app) as session:
        session.post('/api/v1/sessions/guest', json={})
        yield session, app.state.bridge_queue


def test_remote_token_is_distinct_from_cookie_and_old_browser_token(client):
    session, queue = client
    job = queue.enqueue(SITE, 'blue-parrot-ru', uuid4())
    body = {'claim_key': str(uuid4())}
    assert session.post('/api/v1/bridge/worker/claim', json=body).status_code == 401
    assert session.post('/api/v1/bridge/worker/claim', headers={'Authorization': 'Bearer ' + OLD}, json=body).status_code == 401
    response = session.post('/api/v1/bridge/worker/claim', headers=AUTH, json=body)
    assert response.status_code == 200 and response.json()['job']['job_id'] == job
    assert TOKEN not in repr(SETTINGS)
    billing = reserve_body(response.json()['job'])
    assert session.post('/api/v1/bridge/worker/billing/reserve', json=billing).status_code == 401


def test_server_derives_exact_upper_bound_and_lease_before_reserving(client, monkeypatch):
    session, queue = client
    packet = claim(session, queue)
    body = reserve_body(packet)
    async def never_generate(*args):
        pytest.fail('site server must never generate using xAI')
    monkeypatch.setattr(XAIProvider, 'generate', never_generate)
    for change in ({'job_id': str(uuid4())}, {'lease_id': str(uuid4())}, {'attempt': 2},
                   {'model': 'different-model'}, {'upper_ticks': 1}, {'max_output_tokens': 4000}):
        response = session.post('/api/v1/bridge/worker/billing/reserve', headers=AUTH, json=body | change)
        assert response.status_code == 409
    assert session.post('/api/v1/bridge/worker/billing/reserve', headers=AUTH, json=body).status_code == 200
    assert session.post('/api/v1/bridge/worker/billing/reserve', headers=AUTH, json=body).status_code == 200
    with queue.db() as db:
        row = db.execute('SELECT * FROM xai_spend').fetchone()
        assert row['reserved'] == body['upper_ticks'] and row['charged'] == body['upper_ticks']
        assert db.execute('SELECT count(*) FROM xai_spend').fetchone()[0] == 1


def test_budget_blocks_before_permission_to_send_and_persists_across_server_restart(tmp_path, monkeypatch):
    monkeypatch.setenv('XAI_LIFETIME_BUDGET_USD', '.08')
    monkeypatch.setenv('XAI_DAILY_BUDGET_USD', '.08')
    # Derive a two-reservation barrier from the real current prompt size. The
    # methodological instruction can change without turning this into a text-size test.
    import json
    from pathlib import Path
    from decimal import Decimal
    from apps.bridge.xai_provider import USD_TICKS
    example=json.loads((Path(__file__).resolve().parents[2] / 'chatgpt-project/examples/blue-parrot.input.json').read_text(encoding='utf-8'))
    limit=str(Decimal(XAIProvider(server_budget_settings()).reserve_ticks(example)) * Decimal('1.5') / USD_TICKS)
    monkeypatch.setenv('XAI_LIFETIME_BUDGET_USD', limit)
    monkeypatch.setenv('XAI_DAILY_BUDGET_USD', limit)
    path = str(tmp_path / 'site.db')
    app = create_app(path, mode='disabled', dispatch_settings=SETTINGS)
    with TestClient(app) as session:
        queue = app.state.bridge_queue
        packet = claim(session, queue)
        assert session.post('/api/v1/bridge/worker/billing/reserve', headers=AUTH, json=reserve_body(packet)).status_code == 200
        lease = {key: packet[key] for key in ('job_id', 'lease_id', 'attempt')}
        assert session.post('/api/v1/bridge/worker/billing/sent', headers=AUTH, json=lease).status_code == 200
        session.post('/api/v1/bridge/worker/fail', headers=AUTH, json=lease | {'error': 'submission_uncertain'})
    restored = create_app(path, mode='disabled', dispatch_settings=SETTINGS)
    with TestClient(restored) as session:
        queue = restored.state.bridge_queue
        # Advance the ledger clock to avoid making this a rate-limit test.
        queue.clock = lambda: 1_900_000_000.0
        with queue.db() as db:
            db.execute('UPDATE xai_spend SET created=?', (queue.clock() - 6,))
        packet = claim(session, queue)
        response = session.post('/api/v1/bridge/worker/billing/reserve', headers=AUTH, json=reserve_body(packet))
        assert response.status_code == 409 and response.json()['detail'] == 'budget_exceeded'
        lease = {key: packet[key] for key in ('job_id', 'lease_id', 'attempt')}
        response = session.post('/api/v1/bridge/worker/billing/sent', headers=AUTH, json=lease)
        assert response.status_code == 409
        with queue.db() as db:
            assert db.execute('SELECT count(*) FROM xai_spend').fetchone()[0] == 1


@pytest.mark.parametrize('deleted', [False, True])
def test_actual_billing_survives_cancel_or_delete_and_unknown_keys_cannot_settle(client, deleted):
    session, queue = client
    packet = claim(session, queue)
    assert session.post('/api/v1/bridge/worker/billing/reserve', headers=AUTH, json=reserve_body(packet)).status_code == 200
    lease = {key: packet[key] for key in ('job_id', 'lease_id', 'attempt')}
    assert session.post('/api/v1/bridge/worker/billing/sent', headers=AUTH, json=lease).status_code == 200
    from uuid import UUID
    (queue.delete if deleted else queue.cancel)(SITE, UUID(packet['job_id']))
    finish = lease | {'state': 'completed', 'telemetry': {'provider': 'xai', 'model': 'grok-4.3',
        'cost_ticks': 123456, 'cost_usd': '999', 'cost_basis': 'billed_xai_ticks', 'status': 'completed'}}
    unknown = finish | {'lease_id': str(uuid4())}
    assert session.post('/api/v1/bridge/worker/billing/finish', headers=AUTH, json=unknown).status_code == 409
    assert session.post('/api/v1/bridge/worker/billing/finish', headers=AUTH, json=finish).status_code == 200
    assert session.post('/api/v1/bridge/worker/billing/finish', headers=AUTH, json=finish).status_code == 200
    with queue.db() as db:
        row = db.execute('SELECT * FROM xai_spend').fetchone()
        assert row['charged'] == 123456 and '999' not in row['telemetry']


def test_browser_worker_cannot_use_billing_routes(tmp_path):
    settings = replace(SETTINGS, transport='chatgpt_browser')
    app = create_app(str(tmp_path / 'site.db'), mode='disabled', dispatch_settings=settings)
    with TestClient(app) as session:
        response = session.post('/api/v1/bridge/worker/billing/sent',
            headers={'Authorization': 'Bearer ' + OLD},
            json={'job_id': str(uuid4()), 'lease_id': str(uuid4()), 'attempt': 1})
        assert response.status_code == 503 and response.json()['detail'] == 'billing_disabled'


def test_valid_decimal_cost_representation_can_use_exponent(client):
    session, queue = client
    packet = claim(session, queue)
    assert session.post('/api/v1/bridge/worker/billing/reserve', headers=AUTH, json=reserve_body(packet)).status_code == 200
    lease = {key: packet[key] for key in ('job_id', 'lease_id', 'attempt')}
    finish = lease | {'state': 'completed', 'telemetry': {'cost_ticks': 1, 'cost_usd': '1E-10'}}
    assert session.post('/api/v1/bridge/worker/billing/finish', headers=AUTH, json=finish).status_code == 200
