"""Provider migration must not resend earlier consented jobs to another service."""
from uuid import UUID, uuid4

import pytest

from apps.bridge.queue import BridgeError, Principal, Queue
from test_dispatch import answer

SITE = Principal('site', 'owner', frozenset({'site'}))
BROWSER = Principal('sonnic-dispatcher', 'service', frozenset({'dispatch'}))
API = Principal('sonnic-xai-worker', 'service', frozenset({'dispatch'}))
MANUAL = Principal('mcp', 'owner', frozenset({'worker'}))


def test_legacy_database_migration_keeps_browser_consent(tmp_path):
    browser = Queue(tmp_path / 'bridge.db')
    old = browser.enqueue(SITE, 'blue-parrot-ru', uuid4())
    # Recreate the immediately preceding deployed schema, which lacked the pin.
    with browser.db() as db:
        db.execute('ALTER TABLE jobs DROP COLUMN processing_transport')
    api = Queue(browser.path, processing_transport='xai_api')
    assert api.snapshot_for_site(SITE, UUID(old))['processing_transport'] == 'chatgpt_browser'
    assert api.claim_next(API, uuid4()) is None
    fresh = api.enqueue(SITE, 'blue-parrot-ru', uuid4())
    packet = api.claim_next(API, uuid4())
    assert str(packet.job_id) == fresh
    assert api.submit_dispatch(API, answer(packet)) == 'completed'
    assert api.status(SITE, UUID(old))['state'] == 'queued'


def test_retry_and_reused_request_cannot_change_provider(tmp_path):
    browser = Queue(tmp_path / 'bridge.db')
    request = uuid4()
    job = browser.enqueue(SITE, 'blue-parrot-ru', request)
    packet = browser.claim_next(BROWSER, uuid4())
    browser.fail_dispatch(BROWSER, packet.job_id, packet.lease_id, packet.attempt, 'page_changed')
    api = Queue(browser.path, processing_transport='xai_api')
    with pytest.raises(BridgeError, match='provider_changed'):
        api.retry(SITE, UUID(job))
    with pytest.raises(BridgeError, match='provider_changed'):
        api.enqueue(SITE, 'blue-parrot-ru', request)
    assert api.status(SITE, UUID(job))['state'] == 'failed'
    assert api.claim_next(API, uuid4()) is None
    # The original provider can still retry under the original stored pin.
    browser.retry(SITE, UUID(job))
    assert browser.claim_next(BROWSER, uuid4()).job_id == UUID(job)


def test_changed_provider_cannot_recover_receipt_or_accept_late_output(tmp_path):
    browser = Queue(tmp_path / 'bridge.db')
    browser.enqueue(SITE, 'blue-parrot-ru', uuid4())
    key = uuid4()
    packet = browser.claim_next(BROWSER, key)
    api = Queue(browser.path, processing_transport='xai_api')
    with pytest.raises(BridgeError, match='provider_changed'):
        api.claim_next(API, key)
    with pytest.raises(BridgeError, match='provider_changed'):
        api.submit_dispatch(BROWSER, answer(packet))
    with pytest.raises(BridgeError, match='provider_changed'):
        api.claim(MANUAL, packet.job_id, uuid4())


def test_api_job_is_not_available_to_browser_or_manual_mcp(tmp_path):
    api = Queue(tmp_path / 'bridge.db', processing_transport='xai_api')
    job = UUID(api.enqueue(SITE, 'blue-parrot-ru', uuid4()))
    browser = Queue(api.path)
    assert browser.claim_next(BROWSER, uuid4()) is None
    with pytest.raises(BridgeError, match='provider_changed'):
        browser.claim(MANUAL, job, uuid4())
    with pytest.raises(BridgeError, match='provider_changed'):
        api.claim(MANUAL, job, uuid4())
    assert api.claim_next(API, uuid4()).job_id == job


def test_deleted_job_receipt_is_a_fixed_conflict(tmp_path):
    queue = Queue(tmp_path / 'bridge.db')
    job = queue.enqueue(SITE, 'blue-parrot-ru', uuid4())
    key = uuid4()
    queue.claim_next(BROWSER, key)
    with queue.db() as db:
        db.execute('DELETE FROM jobs WHERE id=?', (job,))
    with pytest.raises(BridgeError, match='claim_no_longer_active'):
        queue.claim_next(BROWSER, key)


def test_availability_is_scoped_to_selected_provider_worker(tmp_path):
    now = [1000.0]
    queue = Queue(tmp_path / 'bridge.db', clock=lambda: now[0])
    queue.heartbeat(BROWSER, 'ready')
    assert queue.availability(API.subject) == 'offline'
    now[0] += 1
    queue.heartbeat(API, 'busy')
    now[0] += 1
    queue.heartbeat(BROWSER, 'offline')
    assert queue.availability(API.subject) == 'busy'
    assert queue.availability(BROWSER.subject) == queue.availability() == 'offline'


def test_unknown_transport_is_rejected_before_database_creation(tmp_path):
    with pytest.raises(ValueError, match='invalid_processing_transport'):
        Queue(tmp_path / 'bridge.db', processing_transport='unexpected')
    assert not (tmp_path / 'bridge.db').exists()
