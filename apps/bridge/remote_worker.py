"""Small remote xAI worker. The site's HTTP dispatcher owns leases and billing."""
import argparse
import asyncio
import os
from pathlib import Path
from urllib.parse import urlsplit

import httpx

from .api_worker import APIWorker, Journal, SERVICE, single_instance
from .contracts import JobInput
from .queue import BridgeError
from .xai_provider import XAIError, XAIProvider, XAISettings


class RemoteTransportError(Exception):
    def __init__(self):
        super().__init__('remote_transport_unavailable')


class RemoteQueue:
    def __init__(self, origin, token, *, transport=None):
        parsed = urlsplit(origin)
        if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
                or parsed.path not in {'', '/'} or parsed.query or parsed.fragment
                or len(token) < 32):
            raise ValueError('invalid_remote_worker_configuration')
        self.client = httpx.Client(base_url=origin.rstrip('/'), timeout=30, trust_env=False,
                                   follow_redirects=False, transport=transport,
                                   headers={'Authorization': 'Bearer ' + token})

    def close(self):
        self.client.close()

    def request(self, action, body):
        try:
            response = self.client.post('/api/v1/bridge/worker/' + action, json=body)
        except httpx.HTTPError:
            raise RemoteTransportError() from None
        if response.status_code in {401, 403}:
            raise XAIError('provider_auth')
        if response.status_code >= 500:
            raise RemoteTransportError()
        try:
            value = response.json()
        except (ValueError, TypeError):
            raise RemoteTransportError() from None
        if not response.is_success:
            code = value.get('detail') if isinstance(value, dict) else None
            if code in XAIError.CODES:
                raise XAIError(code)
            if code in {'claim_no_longer_active', 'worker_busy', 'provider_changed',
                        'stale_or_mismatched_result', 'job_not_leased', 'job_not_found',
                        'job_expired', 'result_conflict', 'forbidden', 'billing_record_not_found'}:
                raise BridgeError(code)
            raise XAIError('provider_unavailable')
        if not isinstance(value, dict):
            raise RemoteTransportError()
        return value

    def heartbeat(self, service, state):
        self.request('heartbeat', {'state': state})

    def claim_next(self, service, claim_key, allow_personal=False):
        value = self.request('claim', {'claim_key': str(claim_key)})
        if 'job' not in value:
            raise RemoteTransportError()
        try:
            return JobInput.model_validate(value['job']) if value['job'] is not None else None
        except ValueError:
            raise XAIError('invalid_model_output') from None

    @staticmethod
    def lease(job_id, lease_id, attempt):
        return {'job_id': str(job_id), 'lease_id': str(lease_id), 'attempt': attempt}

    def renew(self, service, job_id, lease_id, attempt):
        return self.request('renew', self.lease(job_id, lease_id, attempt))

    def fail_dispatch(self, service, job_id, lease_id, attempt, error):
        self.request('fail', self.lease(job_id, lease_id, attempt) | {'error': error})

    def submit_dispatch(self, service, output):
        payload = output.model_dump(mode='json')
        if payload.get('deep') is None:
            payload.pop('deep', None)
        value = self.request('submit', payload)
        if value.get('state') != 'completed':
            raise RemoteTransportError()
        return value['state']


class RemoteLedger:
    def __init__(self, queue, settings):
        self.queue, self.settings = queue, settings

    @staticmethod
    def lease(packet):
        return {name: packet[name] for name in ('job_id', 'lease_id', 'attempt')}

    def reserve(self, packet, upper):
        self.queue.request('billing/reserve', self.lease(packet) | {
            'upper_ticks': upper, 'model': self.settings.model,
            'max_output_tokens': self.settings.max_output_tokens})

    def sent(self, packet):
        self.queue.request('billing/sent', self.lease(packet))

    def finish(self, packet, stats, state):
        try:
            self.queue.request('billing/finish', self.lease(packet) | {'telemetry': stats, 'state': state})
        except BridgeError as error:
            if str(error) != 'billing_record_not_found':
                raise
            if stats or state in {'completed', 'submission_uncertain'}:
                raise XAIError('submission_uncertain') from None
            # A budget rejection happened before a reservation or a paid call.


async def run(once=False):
    from .provider_selection import selected_provider
    transport, provider = selected_provider()
    settings = provider.settings
    token_name = 'SONNIC_OPENAI_WORKER_TOKEN' if transport == 'openai_api' else 'SONNIC_XAI_WORKER_TOKEN'
    queue = RemoteQueue(os.environ['SONNIC_WORKER_SERVER'], os.environ[token_name])
    journal = Journal(Path(os.getenv('SONNIC_WORKER_STATE', '/var/lib/sonnic-openai' if transport == 'openai_api' else '/var/lib/sonnic-xai')))
    worker = APIWorker(queue, provider, journal,
                       ledger=RemoteLedger(queue, settings),
                       allow_personal=(transport == 'openai_api' and
                                       os.getenv('SONNIC_WORKER_ALLOW_PERSONAL') == 'true'))
    try:
        with single_instance(journal.folder):
            while True:
                if any((journal.folder / name).exists() for name in ('pause.requested', 'stop.requested')):
                    try:
                        queue.heartbeat(worker.service, 'offline')
                    except (RemoteTransportError, XAIError, BridgeError):
                        pass
                    return
                try:
                    await worker.tick()
                except RemoteTransportError:
                    record = journal.read()
                    if record and record.get('stage') in {'claiming', 'claimed', 'delivery'}:
                        # Only repeat unpaid transport or a durable result delivery.
                        if once:
                            raise
                        await asyncio.sleep(10)
                        continue
                    (journal.folder / 'pause.requested').write_text('submission_uncertain\n', encoding='ascii')
                    print('xai_worker_stopped:submission_uncertain', flush=True)
                    return
                except XAIError as error:
                    (journal.folder / 'pause.requested').write_text(error.code + '\n', encoding='ascii')
                    try:
                        queue.heartbeat(worker.service, 'offline')
                    except (RemoteTransportError, XAIError, BridgeError):
                        pass
                    print('xai_worker_stopped:' + error.code, flush=True)
                    return
                if once:
                    return
                await asyncio.sleep(5)
    finally:
        queue.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--once', action='store_true')
    try:
        asyncio.run(run(parser.parse_args().once))
    except (ValueError, KeyError, OSError, BridgeError, RemoteTransportError):
        print('xai_worker_stopped:configuration_or_transport', flush=True)
        raise SystemExit(1) from None
