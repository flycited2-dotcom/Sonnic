"""Install on the Sonnic host after copying this directory to /opt/sonnic/journal."""
from pathlib import Path
import subprocess
from publish import DATES, HERE, ROOT

assert HERE == Path("/opt/sonnic/journal")
assert all((HERE / (slug+".md")).is_file() for _, slug in DATES)
conf = Path("/etc/nginx/sites-available/sonnic-domain")
original = conf.read_text()
anchor = "    location = /robots.txt {"
assert original.count(anchor) == 1
include = "    include /opt/sonnic/journal/routes.conf;"
updated = original
if include not in original:
    updated = original.replace(anchor, include+"\n"+anchor).replace(
        r"Disallow: /mcp\n", r"Disallow: /mcp\nSitemap: https://sonrazbor.ru/sitemap.xml\n")
    (HERE / "nginx.before").write_text(original)
ROOT.mkdir(mode=0o755, exist_ok=True)
subprocess.run(["/usr/bin/python3", str(HERE/"publish.py")], check=True)
assert all((ROOT/name).is_file() for name in ("index.html", "home.html", "metod.html", "info.html", "sitemap.xml"))
try:
    conf.write_text(updated)
    subprocess.run(["nginx","-t"],check=True)
    subprocess.run(["systemctl","reload","nginx"],check=True)
except Exception:
    conf.write_text(original)
    raise
cron = Path("/etc/cron.d/sonnic-journal")
cron.write_text("* * * * * root /usr/bin/flock -n /run/sonnic-journal.lock /usr/bin/python3 /opt/sonnic/journal/publish.py\n")
cron.chmod(0o644)
