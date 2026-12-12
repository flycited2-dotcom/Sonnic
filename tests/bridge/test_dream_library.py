"""Source integrity, exact passages, language expansion and citation boundaries."""
import hashlib
import json
from pathlib import Path

import pytest

from packages.knowledge.library import build, search
from packages.knowledge.retrieval import retrieve
from packages.knowledge import retrieval


def test_local_search_preserves_source_and_exact_passage(tmp_path):
    source={'id':'K001','title':'Synthetic historical book','authors':'Test author',
        'language':'en','tradition':'test_tradition','kind':'historical_dream_dictionary',
        'url':'https://example.org/book','rights':'Test fixture','runtime_use':False}
    text='A parrot sat beside the window. This fictional excerpt has no predictive meaning.'
    fragment={'id':'K001-fragment','source_id':'K001','locator':'page 5, paragraph 2',
              'text':text,'sha256':hashlib.sha256(text.encode()).hexdigest()}
    path=tmp_path/'library.sqlite3'
    build(path,[source],[fragment])
    result=search('Мне приснился попугай',path=path)
    assert len(result)==1 and result[0]['text']==text
    assert result[0]['locator']=='page 5, paragraph 2' and result[0]['runtime_use']==0
    assert search('попугай',path=path,tradition='other_tradition')==[]
    assert search('попугай',path=path,kind='research_note')==[]
    # Untrusted dream text never becomes SQL or an FTS expression.
    assert search('" OR 1=1; DROP TABLE sources; попугай',path=path)[0]['source_id']=='K001'


def test_corrupt_fragment_is_not_indexed(tmp_path):
    with pytest.raises(ValueError,match='chunk_hash_mismatch'):
        build(tmp_path/'library.sqlite3',[{'id':'K001','title':'x','authors':'x','language':'en',
            'tradition':'x','kind':'x','url':'https://example.org','rights':'x','runtime_use':False}],
            [{'id':'x','source_id':'K001','locator':'x','text':'changed','sha256':'a'*64}])
    assert not (tmp_path/'library.sqlite3').exists()


def test_runtime_uses_bounded_local_notes_without_historical_predictions():
    result=retrieve({'dream_text':'I was afraid before a school exam.','wake_emotion':'anxious','locale':'en-US'})
    assert len(result['excerpts'])==4
    ids={c['source_id'] for c in result['excerpts']}
    assert ids=={'R08','R11','R05','R02'}
    assert all('Limit:' in c['text'] and len(c['sha256'])==64 for c in result['excerpts'])
    assert 'school exam' not in json.dumps(result)
    # UI language never selects a culture or dictionary.
    assert retrieve({'dream_text':'same account','locale':'en-US'})==retrieve({'dream_text':'same account','locale':'ru-RU'})


def test_corrupt_knowledge_pack_fails_before_a_paid_call(tmp_path,monkeypatch):
    data=json.loads(retrieval.CARDS.read_text(encoding='utf-8'))
    data['cards'][0]['text']='tampered'
    path=tmp_path/'cards.json';path.write_text(json.dumps(data),encoding='utf-8')
    monkeypatch.setattr(retrieval,'CARDS',path)
    with pytest.raises(ValueError,match='knowledge_integrity_error'):
        retrieve({'dream_text':'a fictional account'})
