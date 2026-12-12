"""Restricted PC-to-VPS transport, independent of visitor cookies and MCP OAuth."""
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
import hmac
import json
import os
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import Field

from apps.api.sonnic.models import Model
from .contracts import JobInput, ExtendedOutput
from .queue import BridgeError, Principal
from .xai_provider import XAIError, XAIProvider, XAISettings, ticks
from .openai_provider import OpenAIProvider, OpenAISettings

WorkerState = Literal['ready', 'busy', 'login_required', 'browser_unavailable', 'model_limit', 'page_changed', 'offline']
Failure = Literal['login_required', 'browser_unavailable', 'model_limit', 'page_changed',
                  'generation_timeout', 'invalid_model_output', 'submission_uncertain',
                  'provider_auth', 'provider_credit', 'provider_rate_limited',
                  'provider_unavailable', 'budget_exceeded']


@dataclass(frozen=True)
class DispatchSettings:
    token: str = ''
    enabled: bool = False
    allow_personal: bool = False
    transport: Literal['chatgpt_browser', 'xai_api', 'openai_api'] = 'chatgpt_browser'
    xai_token: str = field(default='', repr=False)
    openai_token: str = field(default='', repr=False)

    def __post_init__(self):
        if self.transport not in {'chatgpt_browser', 'xai_api', 'openai_api'}:
            raise ValueError('invalid_dispatch_transport')
        if self.enabled and self.transport == 'chatgpt_browser' and len(self.token) < 32:
            raise ValueError('SONNIC_WORKER_TOKEN must contain at least 32 characters')
        if self.xai_token and len(self.xai_token) < 32:
            raise ValueError('SONNIC_XAI_WORKER_TOKEN must contain at least 32 characters')
        if self.openai_token and len(self.openai_token) < 32:
            raise ValueError('SONNIC_OPENAI_WORKER_TOKEN must contain at least 32 characters')

    @property
    def provider(self):
        return {'xai_api': 'xai', 'openai_api': 'openai', 'chatgpt_browser': 'chatgpt'}[self.transport]

    @property
    def worker_subject(self):
        return 'sonnic-' + self.provider + '-worker' if self.transport != 'chatgpt_browser' else 'sonnic-dispatcher'

    @classmethod
    def from_env(cls):
        return cls(os.getenv('SONNIC_WORKER_TOKEN', ''), os.getenv('SONNIC_AUTOMATIC_DISPATCH') == 'true',
                   os.getenv('SONNIC_WORKER_ALLOW_PERSONAL') == 'true',
                   os.getenv('SONNIC_DISPATCH_TRANSPORT', 'chatgpt_browser'),
                   os.getenv('SONNIC_XAI_WORKER_TOKEN', ''), os.getenv('SONNIC_OPENAI_WORKER_TOKEN', ''))


class NextClaim(Model):
    claim_key: UUID


class Lease(Model):
    job_id: UUID
    lease_id: UUID
    attempt: int = Field(ge=1, le=3)


class Failed(Lease):
    error: Failure


class Heartbeat(Model):
    state: WorkerState


class Reserve(Lease):
    upper_ticks: int = Field(strict=True, gt=0, le=10**18)
    model: str = Field(min_length=1, max_length=150)
    max_output_tokens: int = Field(strict=True, ge=256, le=10000)


class BillingTelemetry(Model):
    library_sha256: str | None = Field(default=None, pattern='^[a-f0-9]{64}$')
    retrieved_source_ids: str | None = Field(default=None, max_length=47,
        pattern=r'^R(?:0[1-9]|1[0-2])(?:,R(?:0[1-9]|1[0-2])){0,11}$')
    provider: Literal['xai', 'openai'] | None = None
    model: str | None = Field(default=None, max_length=150)
    prompt_sha256: str | None = Field(default=None, pattern='^[a-f0-9]{64}$')
    input_tokens: int | None = Field(default=None, strict=True, ge=0, le=10**9)
    output_tokens: int | None = Field(default=None, strict=True, ge=0, le=10**9)
    cached_tokens: int | None = Field(default=None, strict=True, ge=0, le=10**9)
    cost_ticks: int | None = Field(default=None, strict=True, ge=0, le=10**18)
    cost_usd: str | None = Field(default=None, max_length=50, pattern=r'^\d+(\.\d+)?([eE][+-]?\d+)?$')
    cost_basis: Literal['billed_xai_ticks', 'reserved_upper_bound', 'estimated_openai_tokens_upper_bound'] | None = None
    status: Literal['completed', 'failed'] | None = None
    input_usd_per_million: str | None = Field(default=None, max_length=50, pattern=r'^\d+(\.\d+)?$')
    output_usd_per_million: str | None = Field(default=None, max_length=50, pattern=r'^\d+(\.\d+)?$')
    response_id: str | None = Field(default=None, max_length=200, pattern='^[A-Za-z0-9_-]+$')
    latency_ms: int | None = Field(default=None, strict=True, ge=0, le=3_600_000)


class Finished(Lease):
    telemetry: BillingTelemetry
    state: Literal['completed', 'provider_auth', 'provider_credit', 'provider_rate_limited',
                   'provider_unavailable', 'budget_exceeded', 'generation_timeout',
                   'invalid_model_output', 'submission_uncertain']


def server_budget_settings(transport='xai_api'):
    """Public billing policy only: the site server never receives an xAI API key."""
    try:
        if transport == 'openai_api':
            return OpenAISettings.from_env(budget_only=True)
        return XAISettings('budget-only', os.getenv('XAI_MODEL', 'grok-4.3'),
            Decimal(os.getenv('XAI_INPUT_USD_PER_MILLION', '1.25')),
            Decimal(os.getenv('XAI_OUTPUT_USD_PER_MILLION', '2.5')),
            int(os.getenv('XAI_MAX_OUTPUT_TOKENS', '3000')),
            ticks(os.getenv('XAI_MAX_JOB_USD', '.10')),
            ticks(os.getenv('XAI_DAILY_BUDGET_USD', '.98')),
            ticks(os.getenv('XAI_LIFETIME_BUDGET_USD', '.98')),
            os.getenv('XAI_REASONING_EFFORT', 'high'))
    except (ValueError, InvalidOperation):
        raise HTTPException(503, 'invalid_budget_configuration') from None


def register_dispatch(app):
    router = APIRouter(prefix='/api/v1/bridge/worker')

    def service(request: Request):
        settings = app.state.dispatch_settings
        token = {'xai_api': settings.xai_token, 'openai_api': settings.openai_token,
                 'chatgpt_browser': settings.token}[settings.transport]
        if not settings.enabled or not token:
            raise HTTPException(503, 'dispatch_disabled')
        supplied = request.headers.get('authorization', '')
        if len(supplied) > 512 or not hmac.compare_digest(supplied.encode(), ('Bearer ' + token).encode()):
            raise HTTPException(401, 'invalid_worker_token')
        return Principal(settings.worker_subject, 'service', frozenset({'dispatch'}))

    def xai_service(actor=Depends(service)):
        if app.state.dispatch_settings.transport not in {'xai_api', 'openai_api'}:
            raise HTTPException(503, 'billing_disabled')
        return actor

    def call(fn, *args):
        try:
            return fn(*args)
        except (BridgeError, XAIError) as exc:
            raise HTTPException(409, str(exc)) from None

    def billing():
        from .api_worker import Ledger
        settings = server_budget_settings(app.state.dispatch_settings.transport)
        provider = OpenAIProvider(settings) if app.state.dispatch_settings.provider == 'openai' else XAIProvider(settings)
        return Ledger(app.state.bridge_queue, settings), provider

    def packet_for_lease(actor, body):
        queue = app.state.bridge_queue
        with queue.db() as db:
            row = queue.service_lease(db, actor, body.job_id, body.lease_id, body.attempt)
            if row['state'] != 'leased':
                raise BridgeError('job_not_leased')
            # The complete prompt and reservation come from the stored input,
            # never from a text or amount supplied by the remote machine.
            return JobInput(job_id=row['id'], lease_id=row['lease_id'], attempt=row['attempt'],
                input_sha256=row['input_hash'], data_class=row['data_class'],
                output_locale=json.loads(row['input'])['locale'],
                dream=json.loads(row['input'])).model_dump(mode='json')

    @router.post('/heartbeat')
    def heartbeat(body: Heartbeat, actor=Depends(service)):
        call(app.state.bridge_queue.heartbeat, actor, body.state)
        return {'ok': True}

    @router.post('/claim')
    def claim(body: NextClaim, actor=Depends(service)):
        job = call(app.state.bridge_queue.claim_next, actor, body.claim_key, app.state.dispatch_settings.allow_personal)
        return {'job': job.model_dump(mode='json') if job else None}

    @router.post('/renew')
    def renew(body: Lease, actor=Depends(service)):
        return call(app.state.bridge_queue.renew, actor, body.job_id, body.lease_id, body.attempt)

    @router.post('/fail')
    def fail(body: Failed, actor=Depends(service)):
        call(app.state.bridge_queue.fail_dispatch, actor, body.job_id, body.lease_id, body.attempt, body.error)
        return {'state': 'failed'}

    @router.post('/submit')
    def submit(body: ExtendedOutput, actor=Depends(service)):
        return {'state': call(app.state.bridge_queue.submit_dispatch, actor, body)}

    @router.post('/billing/reserve')
    def reserve(body: Reserve, actor=Depends(xai_service)):
        packet = call(packet_for_lease, actor, body)
        ledger, provider = billing()
        upper = provider.reserve_ticks(packet)
        if (body.model != provider.settings.model or body.max_output_tokens != provider.settings.max_output_tokens
                or body.upper_ticks != upper):
            raise HTTPException(409, 'billing_policy_mismatch')
        call(ledger.reserve, packet, upper)
        return {'ok': True}

    @router.post('/billing/sent')
    def sent(body: Lease, actor=Depends(xai_service)):
        packet = call(packet_for_lease, actor, body)
        ledger, _ = billing()
        call(ledger.sent, packet)
        return {'ok': True}

    @router.post('/billing/finish')
    def finish(body: Finished, actor=Depends(xai_service)):
        # Settlement must survive visitor cancellation/deletion. The reservation
        # key was created only for the authenticated xAI worker's verified lease.
        ledger, provider = billing()
        packet = body.model_dump(include={'job_id', 'lease_id', 'attempt'}, mode='json')
        with app.state.bridge_queue.db() as db:
            row = db.execute(f'SELECT * FROM {ledger.table} WHERE key=? AND job_id=?',
                             (ledger.key(packet), str(body.job_id))).fetchone()
            if row is None:
                raise HTTPException(409, 'billing_record_not_found')
        stats = body.telemetry.model_dump(exclude_none=True)
        if stats.get('provider', app.state.dispatch_settings.provider) != app.state.dispatch_settings.provider:
            raise HTTPException(409, 'billing_policy_mismatch')
        if stats.get('model', provider.settings.model) != provider.settings.model:
            raise HTTPException(409, 'billing_policy_mismatch')
        if type(stats.get('cost_ticks')) is int:
            stats['cost_usd'] = str(Decimal(stats['cost_ticks']) / 10_000_000_000)
        call(ledger.finish, packet, stats, body.state)
        return {'ok': True}

    app.include_router(router)
