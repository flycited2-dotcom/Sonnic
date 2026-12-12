"""Remote HTTPS worker with real local HTTP/SQLite/journal and free mocked xAI."""
import asyncio
import json
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from apps.api.sonnic.main import create_app
from apps.bridge.api_worker import APIWorker, Journal, SERVICE
from apps.bridge.dispatch import DispatchSettings
from apps.bridge.queue import BridgeError
from apps.bridge.remote_worker import RemoteLedger, RemoteQueue, RemoteTransportError
from apps.bridge import remote_worker
from apps.bridge.xai_provider import XAIError
from test_api_worker import good_provider
from test_dispatch import SITE, TOKEN


ORIGIN = 'https://sonnic.example'
PREFIX = '/api/v1/bridge/worker/'


class LocalServer:
    """Forward MockTransport into TestClient, optionally losing committed replies."""
    def __init__(self, client):
        self.client = client
        self.requests = []
        self.lose = {}

    def __call__(self, request):
        self.requests.append(request)
        assert request.url.scheme == 'https' and request.url.host == 'sonnic.example'
        assert request.headers['authorization'] == 'Bearer ' + TOKEN
        assert request.method == 'POST' and request.url.path.startswith(PREFIX)
        response = self.client.post(request.url.path, content=request.content, headers={
            'Authorization': request.headers['authorization'], 'Content-Type': 'application/json'})
        action = request.url.path.removeprefix(PREFIX)
        if self.lose.get(action, 0):
            assert response.is_success
            self.lose[action] -= 1
            raise httpx.ReadTimeout('private transport diagnostic ' + TOKEN, request=request)
        return httpx.Response(response.status_code, content=response.content,
                              headers={'Content-Type': 'application/json'})

    def bodies(self, action):
        return [json.loads(request.content) for request in self.requests
                if request.url.path == PREFIX + action]


@pytest.fixture
def remote(tmp_path, monkeypatch):
    for name, value in {
        'XAI_MODEL': 'model-selected-by-owner', 'XAI_INPUT_USD_PER_MILLION': '1.25',
        'XAI_OUTPUT_USD_PER_MILLION': '2.5', 'XAI_MAX_OUTPUT_TOKENS': '3000',
        'XAI_MAX_JOB_USD': '.10', 'XAI_DAILY_BUDGET_USD': '1', 'XAI_LIFETIME_BUDGET_USD': '1',
    }.items():
        monkeypatch.setenv(name, value)
    app = create_app(str(tmp_path / 'site.db'), mode='disabled',
                     dispatch_settings=DispatchSettings(enabled=True, transport='xai_api', xai_token=TOKEN))
    with TestClient(app) as client:
        queue = app.state.bridge_queue
        job_id = UUID(queue.enqueue(SITE, 'blue-parrot-ru', uuid4()))
        server = LocalServer(client)
        remote_queue = RemoteQueue(ORIGIN, TOKEN, transport=httpx.MockTransport(server))
        try:
            yield queue, job_id, server, remote_queue, Journal(tmp_path / 'journal')
        finally:
            remote_queue.close()


def worker(queue, journal, calls):
    provider = good_provider(calls)
    return APIWorker(queue, provider, Journal(journal.folder), ledger=RemoteLedger(queue, provider.settings))


def test_remote_worker_completes_using_server_owned_lease_and_billing(remote):
    queue, job_id, server, remote_queue, journal = remote
    calls = []
    assert asyncio.run(worker(remote_queue, journal, calls).tick())
    assert len(calls) == 1 and journal.read() is None
    assert queue.snapshot_for_site(SITE, job_id)['state'] == 'completed'
    with queue.db() as db:
        row = dict(db.execute('SELECT * FROM xai_spend').fetchone())
    assert row['state'] == 'completed' and row['charged'] == 10000
    assert server.bodies('billing/reserve')[0]['upper_ticks'] >= row['charged']
    assert server.bodies('billing/sent') and server.bodies('billing/finish')
    assert TOKEN not in str(row) + json.dumps(server.bodies('billing/finish'))
    assert 'синий попугай' not in str(row)


def test_lost_claim_reply_reuses_durable_key_before_the_single_provider_call(remote):
    queue, job_id, server, remote_queue, journal = remote
    calls = []
    server.lose['claim'] = 1
    with pytest.raises(RemoteTransportError, match='remote_transport_unavailable'):
        asyncio.run(worker(remote_queue, journal, calls).tick())
    assert calls == [] and journal.read()['stage'] == 'claiming'
    key = journal.read()['claim_key']
    assert queue.snapshot_for_site(SITE, job_id)['attempt'] == 1
    assert asyncio.run(worker(remote_queue, journal, calls).tick())
    claims = server.bodies('claim')
    assert len(claims) == 2 and {body['claim_key'] for body in claims} == {key}
    assert len(calls) == 1 and journal.read() is None
    assert queue.snapshot_for_site(SITE, job_id)['attempt'] == 1


def test_lost_reservation_reply_reuses_server_budget_before_payment(remote):
    queue, job_id, server, remote_queue, journal = remote
    calls = []
    server.lose['billing/reserve'] = 1
    with pytest.raises(RemoteTransportError):
        asyncio.run(worker(remote_queue, journal, calls).tick())
    assert calls == [] and journal.read()['stage'] == 'claimed'
    assert asyncio.run(worker(remote_queue, journal, calls).tick())
    assert len(calls) == 1 and len(server.bodies('billing/reserve')) == 2
    assert queue.snapshot_for_site(SITE, job_id)['state'] == 'completed'
    with queue.db() as db:
        assert db.execute('SELECT count(*) FROM xai_spend').fetchone()[0] == 1


def test_lost_paid_send_barrier_reply_never_calls_provider_on_restart(remote):
    queue, job_id, server, remote_queue, journal = remote
    calls = []
    server.lose['billing/sent'] = 1
    with pytest.raises(RemoteTransportError):
        asyncio.run(worker(remote_queue, journal, calls).tick())
    assert calls == [] and journal.read()['stage'] == 'sending'
    with pytest.raises(XAIError, match='submission_uncertain'):
        asyncio.run(worker(remote_queue, journal, calls).tick())
    assert calls == [] and journal.read() is None
    assert queue.snapshot_for_site(SITE, job_id)['error'] == 'submission_uncertain'
    with queue.db() as db:
        row = db.execute('SELECT * FROM xai_spend').fetchone()
        assert row['state'] == 'submission_uncertain' and row['charged'] == row['reserved']


@pytest.mark.parametrize('action', ['billing/finish', 'submit'])
def test_lost_result_delivery_reply_replays_output_without_another_provider_call(remote, action):
    queue, job_id, server, remote_queue, journal = remote
    calls = []
    server.lose[action] = 1
    with pytest.raises(RemoteTransportError):
        asyncio.run(worker(remote_queue, journal, calls).tick())
    assert len(calls) == 1 and journal.read()['stage'] == 'delivery'
    assert asyncio.run(worker(remote_queue, journal, calls).tick())
    assert len(calls) == 1 and journal.read() is None
    assert queue.snapshot_for_site(SITE, job_id)['state'] == 'completed'
    with queue.db() as db:
        row = db.execute('SELECT * FROM xai_spend').fetchone()
        assert row['charged'] == 10000 and row['state'] == 'completed'
    if action == 'submit':
        assert server.bodies('submit')[0] == server.bodies('submit')[1]


@pytest.mark.parametrize('status', [401, 403])
def test_worker_auth_failure_stops_before_any_paid_request(tmp_path, status, caplog):
    requests, calls = [], []
    def transport(request):
        requests.append(request)
        return httpx.Response(status, json={'detail': 'private ' + TOKEN})
    queue = RemoteQueue(ORIGIN, TOKEN, transport=httpx.MockTransport(transport))
    journal = Journal(tmp_path / 'journal')
    try:
        with pytest.raises(XAIError, match='provider_auth') as error:
            asyncio.run(worker(queue, journal, calls).tick())
        assert len(requests) == 1 and calls == [] and journal.read()['stage'] == 'claiming'
        assert TOKEN not in str(error.value) + caplog.text
    finally:
        queue.close()


def test_remote_cli_pauses_on_invalid_worker_auth_without_logging_token(tmp_path, monkeypatch, capsys):
    requests, calls = [], []
    provider = good_provider(calls)
    def transport(request):
        requests.append(request)
        return httpx.Response(401, json={'detail': 'private ' + TOKEN})
    queue = RemoteQueue(ORIGIN, TOKEN, transport=httpx.MockTransport(transport))
    monkeypatch.setenv('SONNIC_WORKER_SERVER', ORIGIN)
    monkeypatch.setenv('SONNIC_XAI_WORKER_TOKEN', TOKEN)
    monkeypatch.setenv('SONNIC_WORKER_STATE', str(tmp_path / 'state'))
    from apps.bridge import provider_selection
    monkeypatch.setattr(provider_selection, 'selected_provider', lambda: ('xai_api', provider))
    monkeypatch.setattr(remote_worker, 'RemoteQueue', lambda *_: queue)
    asyncio.run(remote_worker.run(once=True))
    assert calls == [] and len(requests) == 2
    assert (tmp_path / 'state' / 'pause.requested').read_text().strip() == 'provider_auth'
    assert Journal(tmp_path / 'state').read()['stage'] == 'claiming'
    output = capsys.readouterr().out
    assert output.strip() == 'xai_worker_stopped:provider_auth' and TOKEN not in output


@pytest.mark.parametrize('origin', [
    'http://sonnic.example', 'https://user:password@sonnic.example',
    'https://sonnic.example/path', 'https://sonnic.example/?token=private',
    'https://sonnic.example/#fragment',
])
def test_remote_worker_requires_clean_https_origin(origin):
    with pytest.raises(ValueError, match='invalid_remote_worker_configuration'):
        RemoteQueue(origin, TOKEN)


def test_redirects_never_forward_worker_credentials_to_a_different_origin():
    requests = []
    def transport(request):
        requests.append(request)
        return httpx.Response(307, headers={'Location': 'https://other.example/collect'},
                              json={'detail': 'private ' + TOKEN})
    queue = RemoteQueue(ORIGIN, TOKEN, transport=httpx.MockTransport(transport))
    try:
        with pytest.raises(XAIError, match='provider_unavailable') as error:
            queue.heartbeat(SERVICE, 'ready')
        assert len(requests) == 1 and requests[0].url.host == 'sonnic.example'
        assert TOKEN not in str(error.value)
    finally:
        queue.close()


@pytest.mark.parametrize('kind', ['timeout', 'server', 'malformed'])
def test_remote_transport_errors_are_sanitized_and_not_stale_lease_errors(kind, caplog):
    requests = []
    def transport(request):
        requests.append(request)
        if kind == 'timeout':
            raise httpx.ReadTimeout('private ' + TOKEN, request=request)
        if kind == 'server':
            return httpx.Response(503, text='private ' + TOKEN)
        return httpx.Response(200, text='private ' + TOKEN)
    queue = RemoteQueue(ORIGIN, TOKEN, transport=httpx.MockTransport(transport))
    try:
        with pytest.raises(RemoteTransportError) as error:
            queue.heartbeat(SERVICE, 'ready')
        assert not isinstance(error.value, (BridgeError, XAIError))
        assert len(requests) == 1 and TOKEN not in str(error.value) + caplog.text
    finally:
        queue.close()
