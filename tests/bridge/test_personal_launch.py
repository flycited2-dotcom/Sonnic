"""Release gates for the public form. No network, secrets or real accounts."""
from uuid import uuid4, UUID

import pytest
from fastapi.testclient import TestClient

from apps.api.sonnic.main import create_app
from apps.api.sonnic.models import DreamInput
from apps.bridge.dispatch import DispatchSettings
from apps.bridge.queue import BridgeError, Queue
from test_dispatch import SITE, SERVICE

STORY = 'Я поймала рыбу и сама разжала ладони. Рыба уплыла.'


def test_openai_personal_consent_and_no_stale_synthetic_form(tmp_path):
    settings=DispatchSettings(enabled=True,transport='openai_api',allow_personal=True,
                              openai_token='test-service-token-'+'1'*40)
    app=create_app(str(tmp_path/'api.db'),mode='disabled',dispatch_settings=settings)
    with TestClient(app) as client:
        client.post('/api/v1/sessions/guest',json={})
        from test_openai_bridge import SERVICE as api_service
        app.state.bridge_queue.heartbeat(api_service,'ready')
        body=dict(dream={'dream_text':STORY}, expected_processing_provider='openai',
                  expected_processing_transport='openai_api')
        def send(**extra):
            return client.post('/api/v1/bridge/jobs',headers={'Idempotency-Key':str(uuid4())},
                               json=body | extra)
        assert send().status_code==409
        assert send(synthetic=True).status_code==409
        assert send(personal_consent='openai-2026-12').status_code==201
        assert app.state.bridge_queue.claim_next(api_service,uuid4()) is None
        assert app.state.bridge_queue.claim_next(api_service,uuid4(),True).data_class=='personal'


def test_delete_and_replay_cannot_multiply_calls(tmp_path):
    now=[100000.]
    queue=Queue(tmp_path/'queue.db',clock=lambda:now[0],processing_transport='openai_api')
    def send(key):
        return queue._enqueue(SITE,'personal-input',DreamInput(dream_text=STORY),'personal',key)
    for _ in range(5):
        key=uuid4()
        job=send(key)
        assert send(key)==job
        queue.delete(SITE,UUID(job))
    with pytest.raises(BridgeError,match='rate_limited'):
        send(uuid4())
    now[0]+=601
    job=send(uuid4())
    queue.claim_next(SERVICE,uuid4(),True)
    now[0]+=86400
    queue.heartbeat(SERVICE,'ready')
    with queue.db() as db:
        for table in ('jobs','dispatch_claims','admission'):
            assert db.execute('SELECT count(*) FROM '+table).fetchone()[0]==0
