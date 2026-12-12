from datetime import datetime, timezone, timedelta
from html import escape
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path("/var/www/sonnic-journal")
BASE = "https://sonrazbor.ru"
MSK = timezone(timedelta(hours=3))
DATES = [
    ("2026-12-12 18:00", "byvshiy"), ("2026-12-16 09:00", "voda"),
    ("2026-12-19 09:00", "dom"), ("2026-12-23 09:00", "zapis"),
    ("2026-12-26 09:00", "zuby"), ("2026-12-30 09:00", "kadr"),
    ("2027-01-02 09:00", "ryba"), ("2027-01-06 09:00", "povtor"),
]


def page(path, title, description, body):
    return f"""<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} · Sonnic</title><link rel="canonical" href="{BASE}{path}">
<meta name="description" content="{description}">
<style>
body{{background:#faf7fc;color:#30253e;font:18px/1.65 Arial,sans-serif;max-width:680px;margin:auto;padding:24px 6vw 64px}}
h1,h2,blockquote{{font:normal clamp(33px,6vw,48px)/1.16 Georgia,serif;text-wrap:balance}}
h2{{font-size:28px;margin:36px 0 10px}}blockquote{{margin:20px 0;padding-left:18px;border-left:3px solid #8766ad;font-size:23px;line-height:1.45;font-style:italic}}
a{{color:#573584;text-underline-offset:4px}}header{{display:flex;align-items:center;justify-content:space-between;font-size:16px}}
b{{font:bold 30px Georgia}}small{{display:block;margin:28px 0 6px;color:#625271}}
footer a{{display:inline-block;background:#593686;color:white;padding:13px 20px;border-radius:16px;text-decoration:none}}
</style><header><b>☾ sonnic.</b><a href="/sny">Все статьи</a></header>
<main><h1>{title}</h1>{body}</main>
<footer><small>Истории вымышлены. Сейчас для теста подходят только вымышленные сны.</small>
<a href="/bridge?utm_source=library">Попробовать бесплатный разбор</a></footer></html>"""


def publish(now, root):
    def write(name, data):
        target = root / name
        if target.exists() and target.read_text(encoding="utf8") == data:
            return
        tmp = target.with_suffix(".tmp")
        tmp.write_text(data, encoding="utf8")
        tmp.chmod(0o644)
        tmp.replace(target)

    links = []
    urls = ["/sny"]
    for stamp, slug in DATES:
        date = datetime.fromisoformat(stamp).replace(tzinfo=MSK)
        if date > now:
            continue
        title, *lines = escape((HERE / (slug+".md")).read_text(encoding="utf8").strip(), quote=True).split("\n\n")
        path = "/sny/"+slug
        urls.append(path)
        body = "<small>"+date.strftime("%d.%m.%Y")+" · Редакция Sonnic</small>"
        for line in lines:
            tag = "h2" if line.startswith("### ") else "blockquote" if line.startswith("> ") else "p"
            body += f"<{tag}>{line.removeprefix('### ').removeprefix('> ')}</{tag}>"
        write(slug+".html", page(path, title, lines[0], body))
        links.insert(0, f'<small>{date:%d.%m.%Y}</small><a href="{path}">{title}</a>')
    if links:
        write("index.html", page("/sny", "Как разбирать сны", "Примеры снов и вопросы для самостоятельного разбора.", "".join(links)))
        write("sitemap.xml", '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+
              "".join(f"<url><loc>{BASE}{url}</loc></url>" for url in urls)+"</urlset>")


if __name__ == "__main__":
    publish(datetime.now(MSK), ROOT)
