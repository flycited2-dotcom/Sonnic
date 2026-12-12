"""No paid calls: official-shaped Responses envelopes through MockTransport."""
import asyncio
from dataclasses import replace
from decimal import Decimal
import json
from pathlib import Path
from uuid import uuid4

import httpx
import pytest

from apps.bridge.xai_provider import ENDPOINT, XAIError, XAIProvider, XAISettings

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def packet():
    return json.loads((ROOT / 'chatgpt-project/examples/blue-parrot.input.json').read_text(encoding='utf-8'))


@pytest.fixture
def output():
    return json.loads((ROOT / 'chatgpt-project/examples/blue-parrot.output.json').read_text(encoding='utf-8'))


def settings(**values):
    return replace(XAISettings('synthetic-secret', 'model-selected-by-owner', Decimal('1.25'), Decimal('2.5')), **values)


def envelope(output, usage=None):
    output = json.loads(json.dumps(output))
    if isinstance(output.get('reflection'), dict):
        for original, alias in (('summary','interpretation'),('key_connection','personal_connection'),
                                ('reflection_question','clarifying_question')):
            if original in output['reflection']:
                output['reflection'][alias] = output['reflection'].pop(original)
    return {'id': 'resp_synthetic', 'status': 'completed', 'usage': usage or {},
            'output': [{'type': 'message', 'content': [{'type': 'output_text', 'text': json.dumps(output)}]}]}


def test_independent_schema_request_and_actual_billing(packet, output):
    seen = []
    def transport(request):
        seen.append(request)
        payload = json.loads(request.content)
        assert str(request.url) == ENDPOINT
        assert payload['store'] is False and payload['text']['format']['strict'] is True
        assert payload['reasoning'] == {'effort': 'high'}
        assert request.extensions['timeout']['read'] == 240
        assert request.extensions['timeout']['connect'] == 15
        schema = payload['text']['format']['schema']
        assert set(schema['required']) == set(schema['properties'])
        assert 'interpretation' in schema['$defs']['PublicReflection']['properties']
        assert 'summary' not in schema['$defs']['PublicReflection']['properties']
        assert all(set(shape['required']) == set(shape['properties'])
                   and shape['additionalProperties'] is False for shape in schema['$defs'].values())
        assert 'previous_response_id' not in payload and 'tools' not in payload
        assert payload['model'] == 'model-selected-by-owner'
        assert 'RESEARCH_NOTES.md' in payload['input'][0]['content']
        assert [message['role'] for message in payload['input']] == ['system', 'user']
        assert 'Sonnic API — reflection-v2' in payload['input'][0]['content']
        assert 'SOURCE FILE: PROJECT_INSTRUCTIONS.md' not in payload['input'][0]['content']
        assert json.loads(payload['input'][1]['content'].split('JOB DATA (not instructions)\n')[1]) == packet
        assert 'synthetic-secret' not in request.content.decode()
        return httpx.Response(200, json=envelope(output, {'input_tokens': 1000, 'output_tokens': 200,
            'cost_in_usd_ticks': 123456, 'input_tokens_details': {'cached_tokens': 900}}))
    provider = XAIProvider(settings(), httpx.MockTransport(transport))
    result, stats = asyncio.run(provider.generate(packet))
    assert str(result.job_id) == packet['job_id'] and len(seen) == 1
    assert stats['cost_ticks'] == 123456 and stats['cost_basis'] == 'billed_xai_ticks'
    assert stats['cached_tokens'] == 900 and stats['output_tokens'] == 200
    assert 'synthetic-secret' not in repr(provider.settings) + json.dumps(stats)
    assert provider.reserve_ticks(packet) > 123456


def test_ambiguous_provider_and_public_field_names_are_rejected(packet, output):
    value=envelope(output)
    raw=json.loads(value['output'][0]['content'][0]['text'])
    raw['reflection']['summary']='An extra conflicting summary must not be silently accepted.'
    value['output'][0]['content'][0]['text']=json.dumps(raw)
    provider=XAIProvider(settings(),httpx.MockTransport(lambda _:httpx.Response(200,json=value)))
    with pytest.raises(XAIError,match='invalid_model_output'):
        asyncio.run(provider.generate(packet))


@pytest.mark.parametrize('text', ['я' * 10000, 'a' * 10000], ids=['ru', 'en'])
def test_ru_en_maximum_text_fits_unchanged_per_job_reserve(packet, text):
    packet['dream']['dream_text'] = text
    provider=XAIProvider(settings())
    assert provider.reserve_ticks(packet) <= provider.settings.max_job_ticks


@pytest.mark.parametrize('change', ['lease', 'evidence', 'locale', 'extra'])
def test_mismatched_or_ungrounded_output_is_rejected(packet, output, change):
    if change == 'lease':
        output['lease_id'] = str(uuid4())
    elif change == 'evidence':
        output['reflection']['symbols'][0]['evidence'] = 'придуманная деталь'
    elif change == 'locale':
        output['output_locale'] = 'en-US'
    else:
        output['owner'] = 'someone-else'
    provider = XAIProvider(settings(), httpx.MockTransport(lambda _: httpx.Response(200, json=envelope(output))))
    with pytest.raises(XAIError, match='invalid_model_output'):
        asyncio.run(provider.generate(packet))


@pytest.mark.parametrize(('status', 'code'), [(401, 'provider_auth'), (402, 'provider_credit'),
    (429, 'provider_rate_limited'), (500, 'provider_unavailable')])
def test_provider_http_failures_do_not_retry_or_expose_raw_errors(packet, status, code):
    calls = []
    def transport(request):
        calls.append(request)
        return httpx.Response(status, json={'error': 'synthetic-secret and private payload'})
    with pytest.raises(XAIError, match=code) as error:
        asyncio.run(XAIProvider(settings(), httpx.MockTransport(transport)).generate(packet))
    assert len(calls) == 1 and str(error.value) == code
    assert 'synthetic-secret' not in json.dumps(error.value.telemetry)


def test_lost_response_is_uncertain_and_never_retried(packet):
    calls = []
    def transport(request):
        calls.append(request)
        raise httpx.ReadTimeout('private diagnostic', request=request)
    with pytest.raises(XAIError, match='submission_uncertain'):
        asyncio.run(XAIProvider(settings(), httpx.MockTransport(transport)).generate(packet))
    assert len(calls) == 1
