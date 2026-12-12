"""Free tests for OpenAI billing, single submission, consent and remote delivery."""
import asyncio
from dataclasses import replace
from decimal import Decimal
import json
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from apps.api.sonnic.main import create_app
from apps.bridge.api_worker import APIWorker, Journal, Ledger
from apps.bridge.contracts import JobInput
from apps.bridge.dispatch import DispatchSettings
from apps.bridge.openai_provider import ENDPOINT, OpenAIProvider, OpenAISettings, ProviderError
from apps.bridge.queue import BridgeError, Principal, Queue
from apps.bridge.remote_worker import RemoteLedger, RemoteQueue
from test_dispatch import answer
from test_xai_provider import envelope

ROOT = Path(__file__).resolve().parents[2]
SITE = Principal('site', 'owner', frozenset({'site'}))
SERVICE = Principal('sonnic-openai-worker', 'service', frozenset({'dispatch'}))
TOKEN = 'openai-test-worker-' + 'o' * 40


def settings(**values):
    return replace(OpenAISettings('sk-synthetic-secret', 'gpt-6-luna', Decimal('0.10'), Decimal('0.50')), **values)


@pytest.fixture
def packet():
    return json.loads((ROOT / 'chatgpt-project/examples/blue-parrot.input.json').read_text(encoding='utf-8'))


def good_transport(calls):
    def send(request):
        calls.append(request)
        payload = json.loads(request.content)
        assert str(request.url) == ENDPOINT
        assert payload['store'] is False and payload['service_tier'] == 'default'
        assert 'tools' not in payload and 'previous_response_id' not in payload
        assert payload['text']['format']['strict'] is True
        packet = JobInput.model_validate_json(payload['input'][1]['content'].split('JOB DATA (not instructions)\n')[-1])
        result = answer(packet).model_dump(mode='json')
        example = json.loads((ROOT / 'chatgpt-project/examples/blue-parrot.output.json').read_text(encoding='utf-8'))
        result['reflection'].update({name: example['reflection'][name]
            for name in ('summary', 'key_connection', 'reflection_question')})
        # This xAI-only billing field must never be used by the OpenAI adapter.
        return httpx.Response(200, json=envelope(result, {'input_tokens': 1000,
            'output_tokens': 200, 'cost_in_usd_ticks': 1,
            'input_tokens_details': {'cached_tokens': 900}}))
    return send


def test_one_independent_call_and_conservative_usage_cost(packet):
    calls = []
    provider = OpenAIProvider(settings(), httpx.MockTransport(good_transport(calls)))
    result, stats = asyncio.run(provider.generate(packet))
    assert str(result.job_id) == packet['job_id'] and len(calls) == 1
    assert stats['provider'] == 'openai' and stats['cost_ticks'] == 2_250_000
    assert stats['cost_basis'] == 'estimated_openai_tokens_upper_bound'
    assert provider.reserve_ticks(packet) > stats['cost_ticks']
    assert 'sk-synthetic-secret' not in repr(provider.settings) + json.dumps(stats)


@pytest.mark.parametrize(('status','code','expected'), [(401,None,'provider_auth'),
    (429,'insufficient_quota','provider_credit'), (429,'rate_limit_exceeded','provider_rate_limited'),
    (500,None,'provider_unavailable')])
def test_errors_do_not_retry_or_disclose_private_body(packet, status, code, expected):
    calls = []
    def send(request):
        calls.append(request)
        return httpx.Response(status, json={'error': {'code': code, 'message': 'PRIVATE secret'}})
    with pytest.raises(ProviderError, match=expected) as error:
        asyncio.run(OpenAIProvider(settings(), httpx.MockTransport(send)).generate(packet))
    assert len(calls) == 1 and 'PRIVATE' not in str(error.value) + json.dumps(error.value.telemetry)


def test_timeout_never_retries(packet):
    calls = []
    def send(request):
        calls.append(request)
        raise httpx.ReadTimeout('private', request=request)
    with pytest.raises(ProviderError, match='submission_uncertain'):
        asyncio.run(OpenAIProvider(settings(), httpx.MockTransport(send)).generate(packet))
    assert len(calls) == 1


def test_unsupplied_source_cannot_be_fabricated(packet):
    calls=[]
    good=good_transport(calls)
    def send(request):
        response=good(request)
        value=response.json()
        output=json.loads(value['output'][0]['content'][0]['text'])
        output['source_use']=[{'source_id':'R04','note':'An unsupplied attribution must be rejected.'}]
        value['output'][0]['content'][0]['text']=json.dumps(output)
        return httpx.Response(200,json=value)
    with pytest.raises(ProviderError,match='invalid_model_output'):
        asyncio.run(OpenAIProvider(settings(),httpx.MockTransport(send)).generate(packet))
    assert len(calls)==1


def test_key_and_explicit_paid_opt_in_required(monkeypatch):
    monkeypatch.delenv('OPENAI_ALLOW_PAID_REQUESTS', raising=False)
    with pytest.raises(ValueError, match='openai_paid_requests_disabled'):
        OpenAISettings.from_env()
    for name,value in {'OPENAI_MODEL':'gpt-6-luna', 'OPENAI_INPUT_USD_PER_MILLION':'0.10',
                       'OPENAI_OUTPUT_USD_PER_MILLION':'0.50'}.items():
        monkeypatch.setenv(name,value)
    monkeypatch.delenv('OPENAI_API_KEY', raising=False)
    assert OpenAISettings.from_env(budget_only=True).api_key == 'budget-only'
    monkeypatch.setenv('OPENAI_ALLOW_PAID_REQUESTS', 'true')
    with pytest.raises(ValueError, match='invalid_openai_configuration'):
        OpenAISettings.from_env()


def test_openai_cannot_claim_old_xai_jobs_or_change_retry_provider(tmp_path):
    old = Queue(tmp_path / 'bridge.db', processing_transport='xai_api')
    job = UUID(old.enqueue(SITE,'blue-parrot-ru',uuid4()))
    new = Queue(old.path, processing_transport='openai_api')
    assert new.claim_next(SERVICE,uuid4()) is None
    with pytest.raises(BridgeError, match='provider_changed'):
        new.retry(SITE, job)
    assert new.snapshot_for_site(SITE,job)['processing_transport'] == 'xai_api'


def test_remote_round_trip_with_separate_token_ledger_and_consent(tmp_path, monkeypatch):
    for name,value in {'OPENAI_MODEL':'gpt-6-luna','OPENAI_INPUT_USD_PER_MILLION':'0.10',
        'OPENAI_OUTPUT_USD_PER_MILLION':'0.50','OPENAI_MAX_JOB_USD':'.75',
        'OPENAI_DAILY_BUDGET_USD':'2','OPENAI_LIFETIME_BUDGET_USD':'2'}.items():
        monkeypatch.setenv(name,value)
    dispatch = DispatchSettings(enabled=True, transport='openai_api', openai_token=TOKEN)
    app = create_app(str(tmp_path / 'site.db'),mode='disabled',dispatch_settings=dispatch)
    calls=[]
    provider=OpenAIProvider(settings(),httpx.MockTransport(good_transport(calls)))
    with TestClient(app) as client:
        client.post('/api/v1/sessions/guest',json={})
        queue=app.state.bridge_queue
        queue.heartbeat(SERVICE,'ready')
        config=client.get('/api/v1/bridge/config').json()
        assert config['processing_provider']=='openai' and config['processor_connected'] is True
        endpoint='/api/v1/bridge/jobs'
        rejected=client.post(endpoint,headers={'Idempotency-Key':str(uuid4())},json={
            'case_id':'blue-parrot-ru','expected_processing_provider':'xai','expected_processing_transport':'xai_api'})
        assert rejected.status_code==409
        accepted=client.post(endpoint,headers={'Idempotency-Key':str(uuid4())},json={
            'case_id':'blue-parrot-ru','expected_processing_provider':'openai','expected_processing_transport':'openai_api'})
        assert accepted.status_code==201
        wrong=client.post('/api/v1/bridge/worker/heartbeat',headers={'Authorization':'Bearer '+ 'x'*40},json={'state':'ready'})
        assert wrong.status_code==401
        def forward(request):
            response=client.post(request.url.path,content=request.content,headers={
                'Authorization':request.headers['authorization'],'Content-Type':'application/json'})
            return httpx.Response(response.status_code,content=response.content)
        remote=RemoteQueue('https://sonnic.example',TOKEN,transport=httpx.MockTransport(forward))
        try:
            worker=APIWorker(remote,provider,Journal(tmp_path / 'journal'),ledger=RemoteLedger(remote,settings()))
            assert asyncio.run(worker.tick()) is True
        finally:
            remote.close()
        result=client.get(endpoint+'/'+accepted.json()['job_id']).json()
        assert result['state']=='completed' and result['processing_transport']=='openai_api'
        assert len(calls)==1
        with queue.db() as db:
            row=db.execute('SELECT * FROM openai_spend').fetchone()
            assert row['charged']==2_250_000 and row['state']=='completed'
        # Ledger separation preserves existing xAI historical amounts.
        legacy=Ledger(queue,replace(settings()))
        assert legacy.table=='openai_spend'
