"""Single, independent xAI Responses call; no paid retries or conversation state."""
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation, ROUND_CEILING
import hashlib
import json
import os
import time

import httpx

from .contracts import ExtendedOutput, JobOutput
from .prompt import deep_enabled, make_api_instructions, make_api_prompt, validate_output

ENDPOINT = 'https://api.x.ai/v1/responses'
USD_TICKS = 10_000_000_000


class XAIError(Exception):
    CODES = {'provider_auth', 'provider_credit', 'provider_rate_limited', 'provider_unavailable',
             'budget_exceeded', 'generation_timeout', 'invalid_model_output', 'submission_uncertain'}

    def __init__(self, code, telemetry=None):
        self.code = code if code in self.CODES else 'provider_unavailable'
        self.telemetry = telemetry or {}
        super().__init__(self.code)


def ticks(value):
    return int((Decimal(str(value)) * USD_TICKS).to_integral_value(rounding=ROUND_CEILING))


def output_schema():
    schema = (ExtendedOutput if deep_enabled() else JobOutput).model_json_schema()
    def strict_object(node):
        if isinstance(node, dict):
            node.pop('default', None)
            if node.get('type') == 'object':
                node['required'] = list(node.get('properties', {}))
                node['additionalProperties'] = False
            for child in node.values():
                strict_object(child)
        elif isinstance(node, list):
            for child in node:
                strict_object(child)
    strict_object(schema)
    fields = schema['$defs']['PublicReflection']['properties']
    fields['summary']['description'] = (
        'The finished, reader-facing INTERPRETATION, not a plot summary. Address the visitor naturally. '
        'For a meaningful scene write ONE paragraph, 45-65 words and at most 80. Lead with a grounded '
        'possible human theme, justify it through a decisive detail or relationship, and integrate '
        'the stated waking emotion. No standalone plot recap. Explain a useful '
        'distinction beyond the visible obstacle; connect it conditionally to experience without '
        'inventing facts or turning unreported actions into things that never happened. '
        'For an isolated image with no action/relationship/feeling use needs_context and 30-50 words. '
        'No payment, upgrade or subscription copy.')
    fields['summary']['maxLength'] = 1000
    fields['key_connection']['description'] = (
        'Optional expanded details: for reflection write two sentences, about 25-45 words and at most '
        '900 characters. Explain a new connection or a distinct emotion/action-based perspective '
        'grounded in actual details; do not repeat the main interpretation or retell the plot. '
        'The main interpretation must stand on its own. For needs_context stay shorter and explain '
        'one specific information gap without padding or invented meaning.')
    fields['key_connection']['maxLength'] = 900
    fields['reflection_question']['description'] = (
        'ONE short scene-specific question, usually 8-18 words, that distinguishes plausible readings. '
        'Do not force an either/or choice between overlapping possibilities. Do not ask a generic '
        'feelings question, imply blame, or assume an unreported event.')
    fields['reflection_question']['maxLength'] = 220
    # Provider-facing names describe the actual task. The site's historic field
    # name "summary" otherwise encourages a plot recap rather than interpretation.
    aliases = {'summary': 'interpretation', 'key_connection': 'personal_connection',
               'reflection_question': 'clarifying_question'}
    for original, alias in aliases.items():
        fields[alias] = fields.pop(original)
        fields[alias]['title'] = alias.replace('_', ' ').title()
    reflection_schema = schema['$defs']['PublicReflection']
    reflection_schema['required'] = [aliases.get(name, name) for name in reflection_schema['required']]
    return schema


def validate_api_output(text, packet):
    value = json.loads(text)
    reflection = value.get('reflection') if isinstance(value, dict) else None
    if isinstance(reflection, dict):
        for alias, original in (('interpretation', 'summary'), ('personal_connection', 'key_connection'),
                                ('clarifying_question', 'reflection_question')):
            if alias not in reflection or original in reflection:
                raise ValueError('invalid_provider_reflection_fields')
            reflection[original] = reflection.pop(alias)
    return validate_output(json.dumps(value, ensure_ascii=False), packet, check_quality=True)


@dataclass(frozen=True)
class XAISettings:
    api_key: str = field(repr=False)
    model: str
    input_rate: Decimal
    output_rate: Decimal
    max_output_tokens: int = 3000
    max_job_ticks: int = ticks('.10')
    daily_ticks: int = ticks('1')
    lifetime_ticks: int = ticks('1')
    reasoning_effort: str = 'high'

    def __post_init__(self):
        if (not self.api_key.strip() or not self.model.strip() or len(self.model) > 150
                or not self.input_rate.is_finite() or self.input_rate <= 0
                or not self.output_rate.is_finite() or self.output_rate <= 0
                or not 256 <= self.max_output_tokens <= 10000
                or self.reasoning_effort not in {'low', 'medium', 'high'}
                or min(self.max_job_ticks, self.daily_ticks, self.lifetime_ticks) <= 0):
            raise ValueError('invalid_xai_configuration')

    @classmethod
    def from_env(cls):
        if os.getenv('XAI_ALLOW_PAID_REQUESTS') != 'true':
            raise ValueError('xai_paid_requests_disabled')
        try:
            return cls(os.environ['XAI_API_KEY'].strip(), os.environ['XAI_MODEL'].strip(),
                       Decimal(os.environ['XAI_INPUT_USD_PER_MILLION']),
                       Decimal(os.environ['XAI_OUTPUT_USD_PER_MILLION']),
                       int(os.getenv('XAI_MAX_OUTPUT_TOKENS', '3000')),
                       ticks(os.getenv('XAI_MAX_JOB_USD', '.10')),
                       ticks(os.getenv('XAI_DAILY_BUDGET_USD', '1')),
                       ticks(os.getenv('XAI_LIFETIME_BUDGET_USD', '1')),
                       os.getenv('XAI_REASONING_EFFORT', 'high'))
        except (KeyError, ValueError, InvalidOperation):
            raise ValueError('invalid_xai_configuration') from None


class XAIProvider:
    def __init__(self, settings, transport=None):
        self.settings, self.transport = settings, transport

    def payload(self, packet):
        return {'model': self.settings.model, 'store': False,
                'max_output_tokens': self.settings.max_output_tokens,
                'reasoning': {'effort': self.settings.reasoning_effort},
                'input': [{'role': 'system', 'content': make_api_instructions()},
                          {'role': 'user', 'content': make_api_prompt(packet)}],
                'text': {'format': {'type': 'json_schema', 'name': 'sonnic_job_v1',
                                    'strict': True, 'schema': output_schema()}}}

    def reserve_ticks(self, packet):
        # Conservative admission estimate: UTF-8 input bytes plus protocol/schema
        # allowance. The provider limits visible output, not billed reasoning;
        # this reservation is not a provider-enforced hard spending cap.
        length = len(json.dumps(self.payload(packet), ensure_ascii=False).encode('utf-8'))
        upper = ((length + 8192) * self.settings.input_rate
                 + self.settings.max_output_tokens * self.settings.output_rate) / 1_000_000
        return ticks(upper)

    async def generate(self, packet):
        payload = self.payload(packet)
        stats = {'provider': 'xai', 'model': self.settings.model,
                 'prompt_sha256': hashlib.sha256(json.dumps(payload['input'], ensure_ascii=False,
                                                            sort_keys=True).encode()).hexdigest(),
                 'input_tokens': None, 'output_tokens': None, 'cached_tokens': None,
                 'cost_ticks': None, 'cost_basis': 'reserved_upper_bound', 'status': 'failed',
                 'input_usd_per_million': str(self.settings.input_rate),
                 'output_usd_per_million': str(self.settings.output_rate)}
        started = time.monotonic()
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(240, connect=15), trust_env=False, follow_redirects=False,
                                         transport=self.transport) as client:
                response = await client.post(ENDPOINT,
                    headers={'Authorization': 'Bearer ' + self.settings.api_key}, json=payload)
            if response.status_code in {401, 403}:
                raise XAIError('provider_auth')
            if response.status_code == 402:
                raise XAIError('provider_credit')
            if response.status_code == 429:
                raise XAIError('provider_rate_limited')
            if not response.is_success:
                raise XAIError('provider_unavailable')
            envelope = response.json()
            usage = envelope.get('usage') or {}
            for name in ('input_tokens', 'output_tokens'):
                value = usage.get(name)
                if type(value) is int and value >= 0:
                    stats[name] = value
            cached = (usage.get('input_tokens_details') or {}).get('cached_tokens')
            if type(cached) is int and cached >= 0:
                stats['cached_tokens'] = cached
            cost = usage.get('cost_in_usd_ticks')
            if type(cost) is int and cost >= 0:
                stats.update(cost_ticks=cost, cost_usd=str(Decimal(cost) / USD_TICKS), cost_basis='billed_xai_ticks')
            identifier = envelope.get('id')
            if isinstance(identifier, str) and len(identifier) <= 200 and identifier.isascii():
                stats['response_id'] = identifier
            if envelope.get('status') != 'completed':
                raise XAIError('invalid_model_output')
            parts = [part for item in envelope.get('output', []) if item.get('type') == 'message'
                     for part in item.get('content', [])]
            texts = [part['text'] for part in parts if part.get('type') == 'output_text']
            if len(texts) != 1 or any(part.get('type') == 'refusal' for part in parts):
                raise XAIError('invalid_model_output')
            result = validate_api_output(texts[0], packet)
            stats['status'] = 'completed'
            return result, stats
        except httpx.HTTPError:
            # Even a connect failure is treated as uncertain: never bill a retry.
            raise XAIError('submission_uncertain', stats) from None
        except XAIError as exc:
            exc.telemetry = stats
            raise
        except (ValueError, TypeError, KeyError, AttributeError):
            raise XAIError('invalid_model_output', stats) from None
        finally:
            stats['latency_ms'] = round((time.monotonic() - started) * 1000)
