"""Provider selection is public, explicit, and bound to the enqueue consent."""
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest

from apps.api.sonnic.main import create_app
from apps.bridge.dispatch import DispatchSettings
from apps.bridge.queue import Principal

XAI = Principal('sonnic-xai-worker', 'service', frozenset({'dispatch'}))
BROWSER = Principal('sonnic-dispatcher', 'service', frozenset({'dispatch'}))
EXPECTED = {'expected_processing_provider': 'xai', 'expected_processing_transport': 'xai_api'}


@pytest.fixture
def client(tmp_path):
    app = create_app(str(tmp_path / 'site.db'), mode='disabled',
                     dispatch_settings=DispatchSettings(enabled=True, transport='xai_api'))
    with TestClient(app) as session:
        session.post('/api/v1/sessions/guest', json={})
        yield session, app.state.bridge_queue


def test_xai_config_ignores_old_browser_heartbeat(client):
    session, queue = client
    queue.heartbeat(BROWSER, 'ready')
    config = session.get('/api/v1/bridge/config').json()
    assert config['processing_provider'] == 'xai'
    assert config['processing_transport'] == 'xai_api'
    assert config['processor_connected'] is False
    queue.heartbeat(XAI, 'ready')
    config = session.get('/api/v1/bridge/config').json()
    assert config['processor_connected'] is True and config['synthetic_only'] is True
    assert config['personal_input_enabled'] is False


def test_xai_enqueue_requires_matching_consent_before_creating_a_job(client):
    session, queue = client
    queue.heartbeat(XAI, 'ready')
    for fields in ({}, {'expected_processing_provider': 'xai'},
                   {'expected_processing_transport': 'xai_api'},
                   {'expected_processing_provider': 'chatgpt', 'expected_processing_transport': 'chatgpt_browser'}):
        response = session.post('/api/v1/bridge/jobs', headers={'Idempotency-Key': str(uuid4())},
                                json={'case_id': 'blue-parrot-ru', **fields})
        assert response.status_code == 409 and response.json()['detail'] == 'provider_changed'
    with queue.db() as db:
        assert db.execute('SELECT count(*) FROM jobs').fetchone()[0] == 0
    response = session.post('/api/v1/bridge/jobs', headers={'Idempotency-Key': str(uuid4())},
                            json={'case_id': 'blue-parrot-ru', **EXPECTED})
    assert response.status_code == 201
    with queue.db() as db:
        assert db.execute('SELECT processing_transport FROM jobs').fetchone()[0] == 'xai_api'


def test_xai_rejects_browser_worker_even_with_valid_old_token(tmp_path):
    token = 'test-old-worker-token-' + 'x' * 32
    app = create_app(str(tmp_path / 'site.db'), mode='disabled',
                     dispatch_settings=DispatchSettings(token, True, False, 'xai_api'))
    with TestClient(app) as session:
        for action, body in (('heartbeat', {'state': 'ready'}), ('claim', {'claim_key': str(uuid4())})):
            response = session.post('/api/v1/bridge/worker/' + action,
                                    headers={'Authorization': 'Bearer ' + token}, json=body)
            assert response.status_code == 503 and response.json()['detail'] == 'dispatch_disabled'
        with app.state.bridge_queue.db() as db:
            assert db.execute('SELECT count(*) FROM workers').fetchone()[0] == 0


def test_dispatch_transport_is_explicit_and_validated(monkeypatch):
    with pytest.raises(ValueError, match='invalid_dispatch_transport'):
        DispatchSettings(transport='unknown')
    monkeypatch.setenv('SONNIC_DISPATCH_TRANSPORT', 'xai_api')
    monkeypatch.setenv('SONNIC_AUTOMATIC_DISPATCH', 'true')
    monkeypatch.delenv('SONNIC_WORKER_TOKEN', raising=False)
    settings = DispatchSettings.from_env()
    assert settings.transport == 'xai_api' and settings.provider == 'xai'
