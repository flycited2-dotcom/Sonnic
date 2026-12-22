import json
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


def page(path, title, description, body, date=None):
    canonical = BASE + path
    kind = {"/": "WebSite", "/sny": "CollectionPage", "/metod": "AboutPage", "/info": "WebPage"}.get(path,"Article")
    data = {"@context":"https://schema.org", "@type":kind, "url":canonical, "inLanguage":"ru",
            "name":title,"description":description, "publisher":{"@type":"Organization","name":"Sonnic","url":BASE+"/"}}
    if date:
        data.update(headline=title, datePublished=date.isoformat(), author={"@type":"Organization","name":"Редакция Sonnic","url":BASE+"/metod"})
    if path == "/":
        data.update(name="Sonnic", alternateName="Сонразбор")
    doc = json.dumps(data,ensure_ascii=False).replace("<",r"\u003c")
    visits = '<script defer src="/journal/visits.js"></script>' if path != "/info" else ''
    return f"""<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(title)} · Sonnic</title><link rel="canonical" href="{canonical}">
<meta name="description" content="{escape(description)}">
<meta property="og:url" content="{canonical}"><meta property="og:locale" content="ru_RU">
<meta property="og:title" content="{escape(title)}"><meta property="og:description" content="{escape(description)}">
<meta property="og:type" content="{'article' if date else 'website'}"><meta property="og:site_name" content="Sonnic">
<link rel="icon" href="/journal/moon.svg"><link rel="stylesheet" href="/journal/style.css?v=23">
<link rel="preload" href="/journal/manrope.ttf" as="font" type="font/ttf" crossorigin>
<script type="application/ld+json">{doc}</script>{visits}</head><body>
<a class="skip" href="#main">К содержанию</a>
<header><a class="brand" href="/"><img src="/journal/moon.svg" alt="" width="32" height="32">sonnic.</a>
<a class="header-action" href="/bridge?utm_source={'home' if path=='/' else 'library'}">Разобрать сон</a>
<a class="examples" href="/sny">Примеры</a></header>
<main id="main">{body}</main>
<footer><div><a href="/">Сонразбор</a><a href="/sny">Примеры снов</a><a href="/metod">Как понять свой сон</a><a href="/info">Условия и данные</a></div>
Sonnic · Возможные трактовки для размышления. Сервис не ставит диагнозов и не предсказывает события.</footer></body></html>"""


def cta(source="library"):
    return f'<a class="cta" href="/bridge?utm_source={source}">Разобрать сон бесплатно</a>'


def guide():
    return f"""<article><span class="eyebrow">Пример разбора</span>
<h1>Как одна деталь меняет смысл сна</h1>
<p>Представьте, что вам приснилась рыба в ладонях. Многое зависит от того, что произошло дальше и с каким чувством вы проснулись.</p>
<h2>Вы сами отпустили рыбу</h2>
<blockquote>Я поймала рыбу. Все на берегу ждали, что я покажу улов. А я разжала ладони и с облегчением смотрела, как она уплывает.</blockquote>
<p>В этом сне вы сами решаете, что делать с уловом. Возможно, так же хочется поступить и в жизни, даже если окружающие ждут другого решения.</p>
<h2>Рыба выскользнула</h2>
<blockquote>Рыба выскользнула у меня из рук. Я бросилась за ней в воду. Проснулась с досадой.</blockquote>
<p>Теперь важно, как быстро вы бросились за рыбой. Возможно, вам знакомо это желание вернуть то, что ещё секунду назад было в руках.</p>
<h2>Что запомнилось вам?</h2>
<p>Начните с одного момента. Что вы сделали, что изменилось и что осталось с вами после пробуждения? Даже короткой сцены может хватить, чтобы увидеть связь с тем, что вас волнует.</p>
{cta()}<p><a href="/sny">Другие примеры снов</a></p></article>"""


def home(links):
    statement="Один поворот сюжета может изменить весь смысл сна."
    reveal=" ".join(f'<span style="--start:{i*5}%;--stop:{20+i*3}%">{word}</span>'
                    for i,word in enumerate(statement.split()))
    return f"""<section class="intro"><div>
<span class="eyebrow">Разбор снов онлайн</span>
<h1>Что может значить ваш сон?</h1>
<p>Запишите сон или расскажите его голосом. Вы получите личный разбор и увидите, как события сна могут быть связаны с вашими чувствами.</p>
{cta('home')}<small>Без регистрации и банковской карты</small></div>
<div class="sample">{(HERE/'night.svg').read_text(encoding='utf-8')}
<div><span class="eyebrow">Пример сна</span>
<p>«Бежала за поездом. Когда он уехал, я села на скамейку и впервые за весь сон спокойно выдохнула».</p></div></div></section>
<div class="measure"><h2 class="reveal">{reveal}</h2>
<p>Здесь легко сосредоточиться на опоздании. Но что объясняет спокойный выдох на пустой платформе?</p>
<blockquote>Возможно, вам хочется ненадолго перестать торопиться. Пока поезд был рядом, нужно было бежать. Когда он ушёл, появилась возможность сесть и перевести дух.</blockquote>
<p>Что изменилось для вас в ту секунду, когда догонять поезд стало невозможно?</p>
<p><a href="/metod">Другой пример — два сна о рыбе</a></p>
<h2>Как разобрать свой сон</h2>
<ol><li>Опишите самый яркий момент, даже если сохранился только один эпизод.</li>
<li>Добавьте, что вы почувствовали после пробуждения. Это по желанию.</li>
<li>Прочитайте разбор и решите, какая мысль вам близка. Сохраните его в дневнике, если захотите вернуться.</li></ol>
<h2>Сны, которые мы разобрали</h2>{links}<p><a href="/sny">Все примеры</a></p>
<h2>Что важно знать</h2>
<details><summary>Чем Sonnic отличается от обычного сонника?</summary><p>Мы рассматриваем сон целиком. Важно, что вы делали, как менялся сюжет и что вы почувствовали. Даже похожие сны могут иметь разный смысл.</p></details>
<details><summary>Можно ли разобрать сон бесплатно?</summary><p>Да. Вы получите законченную короткую трактовку, объяснение её связи с сюжетом и один вопрос. Для этого достаточно открыть форму.</p></details>
<details><summary>А если я помню только один образ?</summary><p>Напишите, где вы его увидели или что делали рядом с ним. Если деталей мало, в ответе будет один уточняющий вопрос.</p></details>
<details><summary>Можно ли надиктовать сон?</summary><p>Да, в поддерживаемом браузере. Перед отправкой можно исправить текст. Браузер может передать звук своему сервису распознавания.</p></details>
<details><summary>Кто увидит мой сон?</summary><p>Сон не публикуется. Перед отправкой уберите имена, контакты и другие личные данные. <a href="/info">Подробнее о хранении</a>.</p></details>
<details><summary>Как вернуться к разбору?</summary><p>Сохраните его в дневнике в этом браузере. На общем устройстве другие пользователи этого профиля тоже смогут его прочитать.</p></details>
<h2>Начните с того, что помните</h2>{cta('home')}</div>"""


INFO = """<article><h1>Условия и обработка данных</h1>
<p>В Sonnic можно бесплатно разобрать сон. Разбор составляется автоматически и может содержать ошибки. Вы сами решаете, подходит ли предложенное прочтение.</p>
<h2>Перед отправкой</h2><p>Уберите имена, контакты, адреса и подробности, по которым можно узнать вас и других людей. Если вы выбрали диктовку, браузер может передать звук своему сервису распознавания. Sonnic не сохраняет аудио.</p>
<h2>Что получает сервис</h2>
<p>После вашего согласия текст, указанное чувство и настройки языка обрабатываются на сервере Sonnic и передаются внешнему сервису для автоматического разбора. Сохранение ответа для продолжения беседы отключено. У поставщика возможно служебное хранение по <a href="https://platform.openai.com/docs/guides/your-data" rel="noreferrer">его правилам</a>.</p>
<h2>Как удалить запись</h2>
<p>Результат доступен в текущей гостевой сессии. Активная запись на сервере удаляется при очистке через 24 часа после отправки. Раньше это можно сделать в меню действий под ответом. Резервные копии хранятся отдельно, кнопка на сайте их не удаляет.</p>
<p>Дневник сохраняется только по вашему выбору в этом браузере. Удалите запись из него отдельно. Скачанная иллюстрация остаётся на устройстве.</p>
<h2>Посещения</h2><p>Для доступа к результату используется служебный файл cookie. На главной, в примерах и в форме работает Яндекс Метрика. Вебвизор и карта кликов выключены. Мы учитываем просмотры страниц, названия действий и разрешённые метки источников. Мы не включаем текст сна или ответа в события.</p></article>"""


def publish(now, root):
    root.mkdir(exist_ok=True, parents=True)
    def write(name, data):
        target = root / name
        raw = data if isinstance(data, bytes) else data.encode('utf-8')
        if target.exists() and target.read_bytes() == raw:
            return
        tmp = target.with_suffix(".tmp")
        tmp.write_bytes(raw)
        tmp.chmod(0o644)
        tmp.replace(target)

    links = []
    urls = ["/", "/metod", "/sny"]
    for name in ['manrope.ttf','OFL.txt','style.css','moon.svg','visits.js']:
        write(name,(HERE/name).read_bytes())
    for stamp, slug in DATES:
        date = datetime.fromisoformat(stamp).replace(tzinfo=MSK)
        if date > now:
            continue
        title, *lines = (HERE / (slug+".md")).read_text(encoding="utf8").strip().split("\n\n")
        path = "/sny/"+slug
        urls.append(path)
        body = f'<article><small>{date:%d.%m.%Y} · Редакция Sonnic</small><h1>{escape(title)}</h1>'
        for line in lines:
            tag = "h2" if line.startswith("### ") else "blockquote" if line.startswith("> ") else "p"
            body += f"<{tag}>{escape(line.removeprefix('### ').removeprefix('> '))}</{tag}>"
        body += f'<p><a href="/metod">Как одна деталь меняет смысл сна</a></p>{cta()}<p><a href="/sny">Другие сны</a></p></article>'
        write(slug+".html", page(path, title, lines[0][:240], body, date))
        links.insert(0, f'<a class="row" href="{path}"><small>{date:%d.%m.%Y}</small>{escape(title)}</a>')
    write("index.html", page("/sny", "Как разбирать сны", "Примеры снов и вопросы для самостоятельного разбора.",
        '<article><h1>Как разбирать сны</h1><p>Истории о знакомых местах, людях и неожиданных поворотах. В каждой есть деталь, которая помогает проверить предложенную версию.</p>'+ "".join(links)+'<p>'+cta()+'</p></article>'))
    write("metod.html",page("/metod","Как понять свой сон на примере двух похожих сюжетов","Две истории о рыбе в ладонях. Что меняется, если вы сами отпустили рыбу или она выскользнула?",guide()))
    write("info.html",page("/info","Условия и обработка данных","Как хранится сон, кому передаётся текст и как удалить ответ.",INFO))
    write("home.html",page("/","Разбор сна онлайн бесплатно по вашему описанию",
        "Расскажите сон голосом или напишите его. Получите личную трактовку по сюжету сна и вашим чувствам. На русском языке, без регистрации.",home("".join(links[:3]))))
    write("sitemap.xml", '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+
          "".join(f"<url><loc>{BASE}{url}</loc></url>" for url in urls)+"</urlset>")


if __name__ == "__main__":
    publish(datetime.now(MSK), ROOT)
