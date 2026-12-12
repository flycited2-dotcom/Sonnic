"""Exercise the real SQLite queue and prompt assembly without calling an AI or a bank."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from uuid import uuid4

from apps.api.sonnic.models import DreamInput
from apps.bridge.contracts import JobOutput
from apps.bridge.prompt import make_api_prompt
from apps.bridge.queue import BridgeError, Principal, Queue
from apps.bridge.gateway import route_for


def test_launch_burst_and_drain(tmp_path):
    cases=json.loads((Path(__file__).parents[1]/"quality/launch-cases.json").read_text(encoding="utf8"))
    assert len(cases)==28
    queue=Queue(tmp_path/"burst.sqlite3", processing_transport="openai_api")
    worker=Principal("synthetic-worker","service",frozenset({"dispatch"}))
    actors=[Principal("browser",str(uuid4()),frozenset({"site"})) for _ in cases]
    keys=[uuid4() for _ in cases]

    def submit(i):
        case=cases[i]
        dream=DreamInput(dream_text=case["dream_text"],locale=case["locale"],wake_emotion=case["wake_emotion"])
        try:
            return queue._enqueue(actors[i],"synthetic-input",dream,"synthetic",keys[i])
        except BridgeError as exc:
            assert str(exc)=="queue_full"
            return None

    with ThreadPoolExecutor(max_workers=8) as pool:
        jobs=list(pool.map(submit,range(len(cases))))
    assert jobs.count(None)==8
    for i,job in enumerate(jobs):
        if job:
            assert submit(i)==job

    def drain():
        while packet:=queue.claim_next(worker,uuid4()):
            idx=jobs.index(str(packet.job_id))
            text=make_api_prompt(packet.model_dump(mode="json"))
            assert json.loads(text.split("\n",1)[1])["dream"]["dream_text"]==cases[idx]["dream_text"]
            # This fixture proves correlation and delivery only, not interpretation quality.
            fields=packet.model_dump(include={"job_id","lease_id","attempt","input_sha256","output_locale"})
            result=JobOutput(**fields,outcome="refused",safe_message="Synthetic queue exercise only.",reflection=None,source_use=[])
            assert queue.submit_dispatch(worker,result)=="completed"
            snapshot=queue.snapshot_for_site(actors[idx],packet.job_id)
            assert snapshot["state"]=="completed" and snapshot["dream_text"]==cases[idx]["dream_text"]
    drain()
    for i,job in enumerate(jobs):
        if not job:
            jobs[i]=submit(i)
    drain()
    assert len(set(jobs))==28 and all(jobs)
    with queue.db() as db:
        assert db.execute("SELECT COUNT(*) FROM jobs WHERE state='completed' AND attempt=1").fetchone()[0]==28


def test_library_boundary():
    for path in ["/sny","/sny/voda","/sitemap.xml"]:
        assert route_for(path,"GET")=="web"
        assert route_for(path,"POST") is None
    for path in ["/sny/../api","/sny/invalid?job=x","/sny/a/b"]:
        assert route_for(path,"GET") is None
