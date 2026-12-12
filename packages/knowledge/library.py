"""Offline SQLite FTS5 retrieval. No network, embedding service or dream storage."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sqlite3

ROOT=Path(__file__).resolve().parents[2]
DEFAULT_DB=ROOT/'data/library/library.sqlite3'
# Editorial query expansion only. These aliases retrieve passages; they do not
# assign meanings, identities, religions or cultural preferences to a visitor.
ALIASES={
    'bird':['bird','birds','птиц','鳥','鸟'],
    'parrot':['parrot','parrots','попуг','鸚鵡','鹦鹉'],
    'bridge':['bridge','мост','橋','桥'], 'water':['water','вод','水'],
    'house':['house','home','дом','房','屋'], 'window':['window','окн','窗'],
    'snake':['snake','зме','蛇'], 'train':['train','поезд','火車','火车'],
    'death':['death','dead','смерт','умер','死'], 'mother':['mother','матер','мам','母'],
    'father':['father','отец','отц','пап','父'], 'flight':['fly','flying','полёт','летел','飛','飞'],
    'fall':['fall','falling','пад','пада','落'], 'chase':['chase','pursuit','погон','追'],
    'door':['door','двер','門','门'], 'sea':['sea','море','моря','海'],
    'fire':['fire','огон','пожар','火'], 'teeth':['teeth','tooth','зуб','齒','齿'],
    'school':['school','exam','школ','экзамен','學','学'],
    'fear':['fear','afraid','страх','страш','恐'], 'joy':['joy','happy','радос','喜'],
    'memory':['memory','remember','памят','вспом'],
}


def query_terms(text):
    terms=set(re.findall(r'[^\W_]+',text.casefold(),re.UNICODE))
    for english,aliases in ALIASES.items():
        if any(alias.casefold() in text.casefold() for alias in aliases):
            terms.add(english)
            terms.update(a for a in aliases if a.isascii())
    return sorted(t for t in terms if len(t)>2)[:80]


def connect(path):
    path=Path(path)
    db=sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)
    db.row_factory=sqlite3.Row
    return db


def search(text, *, path=DEFAULT_DB, kind=None, tradition=None, limit=5):
    """Return exact source passages, separately labelled by evidence kind."""
    if not 1<=limit<=12:raise ValueError('invalid_result_limit')
    terms=query_terms(text)
    if not terms:return []
    expression=' OR '.join('"'+term.replace('"','""')+'"' for term in terms)
    with connect(path) as db:
        rows=db.execute('''SELECT c.*,s.title,s.authors,s.language,s.tradition,s.kind,
            s.url,s.rights,s.runtime_use,bm25(passages) AS score
            FROM passages JOIN chunks c ON c.id=passages.chunk_id
            JOIN sources s ON s.id=c.source_id WHERE passages MATCH ?
            AND (? IS NULL OR s.kind=?) AND (? IS NULL OR s.tradition=?)
            ORDER BY score,c.id LIMIT ?''',(expression,kind,kind,tradition,tradition,limit)).fetchall()
        return [dict(row) for row in rows]


def build(path, sources, chunks):
    """Atomic deterministic index, usable without an AI key."""
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    temp=path.with_suffix('.building.sqlite3')
    if temp.exists():raise ValueError('unfinished_library_build')
    source_ids={s['id'] for s in sources}
    if len(source_ids)!=len(sources):raise ValueError('duplicate_source_id')
    db=sqlite3.connect(temp)
    try:
        db.executescript('''CREATE TABLE sources(id TEXT PRIMARY KEY,title TEXT,authors TEXT,
            language TEXT,tradition TEXT,kind TEXT,url TEXT,rights TEXT,runtime_use INTEGER);
            CREATE TABLE chunks(id TEXT PRIMARY KEY,source_id TEXT NOT NULL,locator TEXT,
            text TEXT NOT NULL,sha256 TEXT NOT NULL);
            CREATE VIRTUAL TABLE passages USING fts5(chunk_id UNINDEXED,text,terms,
                tokenize='unicode61 remove_diacritics 2');''')
        for source in sources:
            db.execute('INSERT INTO sources VALUES(?,?,?,?,?,?,?,?,?)',tuple(source[n] for n in
                ('id','title','authors','language','tradition','kind','url','rights','runtime_use')))
        for chunk in chunks:
            if chunk['source_id'] not in source_ids:raise ValueError('unknown_source')
            digest=hashlib.sha256(chunk['text'].encode()).hexdigest()
            if digest!=chunk['sha256']:raise ValueError('chunk_hash_mismatch')
            db.execute('INSERT INTO chunks VALUES(?,?,?,?,?)',tuple(chunk[n] for n in
                ('id','source_id','locator','text','sha256')))
            db.execute('INSERT INTO passages VALUES(?,?,?)',
                (chunk['id'],chunk['text'],' '.join(query_terms(chunk['text']))))
        db.commit()
        assert db.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
    finally:db.close()
    temp.replace(path)


def main():
    p=argparse.ArgumentParser();p.add_argument('query');p.add_argument('--kind');p.add_argument('--tradition')
    p.add_argument('--limit',type=int,default=5);args=p.parse_args()
    print(json.dumps(search(args.query,kind=args.kind,tradition=args.tradition,limit=args.limit),
                     ensure_ascii=False,indent=2))


if __name__=='__main__':main()
