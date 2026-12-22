"""Build the minimal remote API worker bundle; no site, database or secrets."""
from io import BytesIO
from pathlib import Path
import hashlib
import re
import tarfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / '.cache' / 'deploy' / 'sonnic-api-worker.tar.gz'
FILES = (
    'apps/api/__init__.py',
    'apps/api/sonnic/__init__.py',
    'apps/api/sonnic/models.py',
    'apps/bridge/__init__.py',
    'apps/bridge/queue.py',
    'apps/bridge/contracts.py',
    'apps/bridge/prompt.py',
    'apps/bridge/xai_provider.py',
    'apps/bridge/openai_provider.py',
    'apps/bridge/provider_selection.py',
    'packages/knowledge/__init__.py',
    'packages/knowledge/retrieval.py',
    'packages/knowledge/research_cards.json',
    'apps/bridge/api_worker.py',
    'apps/bridge/remote_worker.py',
    'packages/prompt_registry/sonnic-api-v2.md',
    'tests/quality/dreams.json',
    'chatgpt-project/PROJECT_INSTRUCTIONS.md',
    'chatgpt-project/STYLE_GUIDE.md',
    'chatgpt-project/CULTURAL_GAPS.md',
    'chatgpt-project/RESEARCH_NOTES.md',
    'deploy/sonnic-xai-worker.service',
    'deploy/sonnic-openai-worker.service',
)


def requirements():
    lines = (ROOT / 'apps/api/requirements.txt').read_text(encoding='utf-8').splitlines()
    selected = []
    for name in ('httpx', 'pydantic'):
        matches = [line for line in lines if line.startswith(name + '==')]
        if len(matches) != 1 or not re.fullmatch(r'[a-z]+==[0-9][A-Za-z0-9.+!-]*', matches[0]):
            raise ValueError(f'{name} must have one exact version pin')
        selected.append(matches[0])
    return ('\n'.join(selected) + '\n').encode('ascii')


def build():
    for name in FILES:
        path = ROOT / name
        if not path.is_file() or path.is_symlink():
            raise ValueError(f'Required worker source is missing or is a symlink: {name}')
    dependencies = requirements()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    temporary = OUT.with_suffix('.tmp')
    with tarfile.open(temporary, 'w:gz') as archive:
        for name in FILES:
            archive.add(ROOT / name, arcname=name, recursive=False)
        member = tarfile.TarInfo('worker-requirements.txt')
        member.size = len(dependencies)
        member.mode = 0o644
        archive.addfile(member, BytesIO(dependencies))
    with tarfile.open(temporary) as archive:
        members = archive.getmembers()
        if (len(members) != len(FILES) + 1
                or {member.name for member in members} != set(FILES) | {'worker-requirements.txt'}
                or not all(member.isfile() for member in members)):
            raise ValueError('Unexpected worker bundle contents')
    temporary.replace(OUT)
    sha = hashlib.sha256(OUT.read_bytes()).hexdigest()
    OUT.with_suffix('.gz.sha256').write_text(sha + '  ' + OUT.name + '\n', encoding='ascii')
    print(f'{OUT}\n{len(FILES) + 1} allowlisted files; {OUT.stat().st_size} bytes; SHA256 {sha}')


if __name__ == '__main__':
    build()
