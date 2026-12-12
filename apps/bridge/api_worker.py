"""Server-side synthetic beta dispatcher: python -m apps.bridge.api_worker."""
import argparse
import asyncio
from contextlib import contextmanager
import json
import os
from pathlib import Path
import time
from uuid import UUID, uuid4

from .contracts import ExtendedOutput
from .queue import BridgeError, Principal, Queue
from .xai_provider import XAIError, XAIProvider, XAISettings

SERVICE = Principal('sonnic-xai-worker', 'service', frozenset({'dispatch'}))
STOP_ERRORS = {'provider_auth', 'provider_credit', 'provider_rate_limited', 'provider_unavailable',
               'budget_exceeded', 'submission_uncertain'}


class Journal:
    def __init__(self, folder):
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.path = self.folder / 'active.json'

    def read(self):
        return json.loads(self.path.read_text(encoding='utf-8')) if self.path.exists() else None

    def save(self, record):
        temporary = self.path.with_suffix('.tmp')
        with temporary.open('w', encoding='utf-8') as stream:
            json.dump(record, stream, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, self.path)
        # Persist directory entries too, where supported by the server platform.
        if os.name != 'nt':
            descriptor = os.open(self.folder, os.O_RDONLY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)

    def clear(self):
        self.path.unlink(missing_ok=True)


@contextmanager
def single_instance(folder):
    with (folder / 'worker.lock').open('a+b') as stream:
        if os.name == 'nt':
            import msvcrt
            stream.write(b'0')
            stream.flush()
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


class Ledger:
    """Metadata only, in the already-backed-up bridge database. All costs are ticks."""
    def __init__(self, queue, settings):
        self.queue, self.settings = queue, settings
        self.table = 'openai_spend' if getattr(settings, 'provider', 'xai') == 'openai' else 'xai_spend'
        with queue.db() as db:
            db.execute(f'''CREATE TABLE IF NOT EXISTS {self.table} (
                key TEXT PRIMARY KEY, job_id TEXT NOT NULL, created REAL NOT NULL,
                reserved INTEGER NOT NULL, charged INTEGER NOT NULL,
                state TEXT NOT NULL, telemetry TEXT NOT NULL DEFAULT '{{}}')''')

    @staticmethod
    def key(packet):
        return ':'.join(str(packet[name]) for name in ('job_id', 'lease_id', 'attempt'))

    def reserve(self, packet, upper):
        key, now = self.key(packet), self.queue.clock()
        with self.queue.db() as db:
            old = db.execute(f'SELECT * FROM {self.table} WHERE key=?', (key,)).fetchone()
            if old:
                if old['state'] != 'reserved':
                    raise XAIError('submission_uncertain')
                return
            day = int(now // 86400) * 86400
            total, daily, recent = db.execute(f'''SELECT coalesce(sum(charged),0),
                coalesce(sum(CASE WHEN created>=? THEN charged ELSE 0 END),0),
                sum(CASE WHEN created>? THEN 1 ELSE 0 END) FROM {self.table}''', (day, now - 60)).fetchone()
            # One request per 5 seconds and at most 6 per minute, even across restarts.
            latest = db.execute(f'SELECT max(created) FROM {self.table}').fetchone()[0]
            if recent and (recent >= 6 or now - latest < 5):
                raise XAIError('provider_rate_limited')
            if (type(upper) is not int or upper <= 0 or upper > self.settings.max_job_ticks
                    or total + upper > self.settings.lifetime_ticks
                    or daily + upper > self.settings.daily_ticks):
                raise XAIError('budget_exceeded')
            db.execute(f'INSERT INTO {self.table}(key,job_id,created,reserved,charged,state) VALUES(?,?,?,?,?,?)',
                       (key, packet['job_id'], now, upper, upper, 'reserved'))

    def sent(self, packet):
        with self.queue.db() as db:
            cursor = db.execute(f"UPDATE {self.table} SET state='sent' WHERE key=? AND state='reserved'", (self.key(packet),))
            if cursor.rowcount != 1:
                raise XAIError('submission_uncertain')

    def finish(self, packet, stats, state):
        # Only trusted fixed metadata from our adapter crosses into the ledger.
        names = {'provider', 'model', 'prompt_sha256', 'input_tokens', 'output_tokens', 'cached_tokens',
                 'cost_ticks', 'cost_usd', 'cost_basis', 'status', 'input_usd_per_million',
                 'output_usd_per_million', 'response_id', 'latency_ms', 'library_sha256', 'retrieved_source_ids'}
        safe = {key: value for key, value in stats.items() if key in names}
        with self.queue.db() as db:
            row = db.execute(f'SELECT * FROM {self.table} WHERE key=?', (self.key(packet),)).fetchone()
            if row is None:
                return
            cost = safe.get('cost_ticks')
            charged = cost if type(cost) is int and cost >= 0 else row['reserved']
            db.execute(f'UPDATE {self.table} SET charged=?,state=?,telemetry=? WHERE key=?',
                       (charged, state, json.dumps(safe), self.key(packet)))


class APIWorker:
    def __init__(self, queue, provider, journal, *, allow_personal=False, ledger=None):
        self.queue, self.provider, self.journal = queue, provider, journal
        self.service = Principal('sonnic-openai-worker', 'service', frozenset({'dispatch'})) if getattr(provider.settings, 'provider', 'xai') == 'openai' else SERVICE
        self.allow_personal = allow_personal
        self.ledger = ledger if ledger is not None else Ledger(queue, provider.settings)

    @staticmethod
    def lease(packet):
        return UUID(packet['job_id']), UUID(packet['lease_id']), packet['attempt']

    async def maintain(self, packet):
        while True:
            self.queue.renew(self.service, *self.lease(packet))
            self.queue.heartbeat(self.service, 'busy')
            await asyncio.sleep(15)

    def fail(self, record, code, stats=None):
        self.ledger.finish(record['packet'], stats or {}, code)
        try:
            self.queue.fail_dispatch(self.service, *self.lease(record['packet']), code)
        except BridgeError:
            pass  # A deleted/cancelled/expired job remains authoritative.
        self.journal.clear()

    def deliver(self, record):
        result = ExtendedOutput.model_validate(record['output'])
        self.ledger.finish(record['packet'], record['telemetry'], 'completed')
        try:
            self.queue.submit_dispatch(self.service, result)
        except BridgeError:
            pass  # Persisted output is never regenerated after a stale/cancelled lease.
        self.journal.clear()

    async def tick(self):
        record = self.journal.read()
        if record and record['stage'] == 'delivery':
            self.deliver(record)
            return True
        if record and record['stage'] == 'sending':
            self.fail(record, 'submission_uncertain')
            raise XAIError('submission_uncertain')
        if not record:
            record = {'stage': 'claiming', 'claim_key': str(uuid4())}
            self.journal.save(record)
        if record['stage'] == 'claiming':
            self.queue.heartbeat(self.service, 'ready')
            try:
                job = self.queue.claim_next(self.service, UUID(record['claim_key']), self.allow_personal)
            except BridgeError as exc:
                if str(exc) in {'claim_no_longer_active', 'worker_busy'}:
                    self.journal.clear()
                    return False
                raise
            if job is None:
                return False
            record.update(stage='claimed', packet=job.model_dump(mode='json'))
            self.journal.save(record)
        packet = record['packet']
        if packet['data_class'] != 'synthetic' and not self.allow_personal:
            self.fail(record, 'invalid_model_output')
            return True
        try:
            self.queue.renew(self.service, *self.lease(packet))
        except BridgeError:
            self.journal.clear()
            return True
        maintenance = generation = None
        try:
            self.ledger.reserve(packet, self.provider.reserve_ticks(packet))
            # The durable barrier precedes the paid HTTP call. Recovery never resends.
            record['stage'] = 'sending'
            self.journal.save(record)
            self.ledger.sent(packet)
            maintenance = asyncio.create_task(self.maintain(packet))
            generation = asyncio.create_task(self.provider.generate(packet))
            done, _ = await asyncio.wait({maintenance, generation}, return_when=asyncio.FIRST_COMPLETED)
            if generation in done:
                output, stats = generation.result()
                record.update(stage='delivery', output=output.model_dump(mode='json'), telemetry=stats)
                self.journal.save(record)
            else:
                maintenance.result()
        except XAIError as exc:
            self.fail(record, exc.code, exc.telemetry)
            if exc.code in STOP_ERRORS:
                raise
            return True
        except (BridgeError, asyncio.CancelledError):
            self.fail(record, 'submission_uncertain')
            raise XAIError('submission_uncertain') from None
        finally:
            tasks = [task for task in (maintenance, generation) if task is not None]
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        self.deliver(record)
        return True


async def run(once=False):
    from .provider_selection import selected_provider
    transport, provider = selected_provider()
    settings = provider.settings
    queue = Queue(Path(os.getenv('SONNIC_DB_PATH', 'data/sonnic.sqlite3') + '.bridge.sqlite3'),
                  job_ttl=600, processing_transport=transport)
    journal = Journal(queue.path.parent / ('openai-worker' if transport == 'openai_api' else 'xai-worker'))
    worker = APIWorker(queue, provider, journal,
                       allow_personal=os.getenv('SONNIC_WORKER_ALLOW_PERSONAL') == 'true')
    with single_instance(journal.folder):
        while True:
            if (journal.folder / 'pause.requested').exists() or (journal.folder / 'stop.requested').exists():
                queue.heartbeat(worker.service, 'offline')
                return
            try:
                await worker.tick()
            except XAIError as exc:
                (journal.folder / 'pause.requested').write_text(exc.code + '\n', encoding='ascii')
                queue.heartbeat(worker.service, 'offline')
                print('xai_worker_stopped:' + exc.code, flush=True)
                return
            if once:
                return
            await asyncio.sleep(5)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--once', action='store_true')
    asyncio.run(run(parser.parse_args().once))
