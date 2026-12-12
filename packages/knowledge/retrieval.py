"""Small audited research-card retrieval used by the OpenAI runtime.

Historical full texts remain available in the offline research index. They are
not silently turned into a universal predictor or assigned by visitor locale.
"""
import hashlib
import json
from pathlib import Path
import re
import sqlite3

CARDS=Path(__file__).with_name('research_cards.json')


def retrieve(dream):
    data=CARDS.read_bytes()
    value=json.loads(data)
    cards=value['cards']
    by_id={c['source_id']:c for c in cards}
    if value['version']!='research-cards-v1' or len(by_id)!=12:
        raise ValueError('invalid_knowledge_pack')
    for card in cards:
        if hashlib.sha256(card['text'].encode()).hexdigest()!=card['sha256']:
            raise ValueError('knowledge_integrity_error')
    # Grounding and cultural limits are always relevant methods. Other results
    # are chosen from the current account; no user identifier or query is saved.
    selected=['R08','R11']
    if dream.get('wake_emotion'):selected.append('R05')
    query=dream.get('dream_text','')+' '+dream.get('wake_emotion','')
    if re.search(r'memor|remember|памят|вспом|school|exam|школ|экзам',query,re.I):selected.append('R02')
    if re.search(r'feel|fear|happy|afraid|чувств|страх|страш|радос',query,re.I) and 'R05' not in selected:
        selected.append('R05')
    tokens=sorted(set(re.findall(r'[^\W_]{4,}',query.casefold())))[:50]
    with sqlite3.connect(':memory:') as db:
        db.execute('CREATE VIRTUAL TABLE notes USING fts5(id UNINDEXED,text)')
        db.executemany('INSERT INTO notes VALUES(?,?)',[(c['source_id'],c['text']) for c in cards])
        if tokens:
            expression=' OR '.join('"'+t+'"' for t in tokens)
            rows=db.execute('SELECT id FROM notes WHERE notes MATCH ? ORDER BY bm25(notes),id LIMIT 4',
                            (expression,)).fetchall()
            selected.extend(row[0] for row in rows)
    selected=list(dict.fromkeys(selected))[:4]
    return {'version':value['version'],'pack_sha256':hashlib.sha256(data).hexdigest(),
            'excerpts':[by_id[sid] for sid in selected]}
