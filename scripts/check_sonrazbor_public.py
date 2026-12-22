"""Read-only production smoke test. Never creates a session or submits a dream."""
from html.parser import HTMLParser
import json
import re
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request
from urllib.error import HTTPError
from xml.etree import ElementTree

BASE = "https://sonrazbor.ru"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Markup(HTMLParser):
    def __init__(self):
        super().__init__()
        self.canonical = []
        self.robots = []
        self.schema = []
        self.reading = False

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == 'link' and values.get('rel') == 'canonical':
            self.canonical.append(values.get('href'))
        if tag == 'meta' and values.get('name') == 'robots':
            self.robots.append(values.get('content', '').lower())
        if tag == 'script' and values.get('type') == 'application/ld+json':
            self.reading = True

    def handle_endtag(self, tag):
        if tag == 'script':
            self.reading = False

    def handle_data(self, data):
        if self.reading:
            self.schema.append(json.loads(data))


def fetch(path, expected=200):
    req = Request(BASE + path, headers={'User-Agent': 'Sonnic public readiness check/1.0'})
    try:
        response = build_opener(NoRedirect).open(req, timeout=15)
    except HTTPError as exc:
        response = exc
    with response:
        if response.status != expected:
            raise RuntimeError(f'{path} HTTP {response.status}, expected {expected}')
        return response.headers, response.read(2_000_000).decode("utf-8")


def main():
    if not __debug__:
        raise RuntimeError("Run without -O to keep checks enabled")
    robots = fetch('/robots.txt')[1].splitlines()
    assert f'Sitemap: {BASE}/sitemap.xml' in robots
    for private in ['/bridge', '/api/']:
        assert 'Disallow: ' + private in robots
    assert 'Disallow: /' not in robots
    xml = ElementTree.fromstring(fetch('/sitemap.xml')[1])
    urls = [elem.text for elem in xml.findall('{*}url/{*}loc')]
    assert len(set(urls)) == len(urls)
    assert all(BASE + path in urls for path in ('/', '/metod', '/sny'))
    for url in urls:
        assert re.fullmatch(re.escape(BASE) + r'/(metod|sny(/[a-z-]+)?)?', url)
        path = urlsplit(url).path
        headers, body = fetch(path)
        doc = Markup()
        doc.feed(body)
        assert doc.canonical == [url], path
        assert 'noindex' not in (headers.get('X-Robots-Tag', '').lower() + ' '.join(doc.robots)), path
        assert any(elem.get('url') == url for elem in doc.schema), path
        print('OK', path)
    for path in ('/bridge', '/api/v1/bridge/config'):
        headers, body = fetch(path)
        assert 'noindex' in headers['X-Robots-Tag'].lower(), path
        if path.endswith('/config'):
            state = json.loads(body)
            assert state['processing_provider'] == 'openai' and state['processor_connected']
            assert state['personal_input_enabled'] and not state['synthetic_only']
    for channel in ('vk', 'youtube', 'dzen', 'ok', 'telegram', 'max'):
        query = '?utm_source=' + channel
        dest = fetch('/' + query, 302)[0]['Location']
        assert dest in ('/bridge' + query, BASE + '/bridge' + query), channel
    print(len(urls), 'public pages, OpenAI ready, private routes excluded, six campaign links OK')


if __name__ == '__main__':
    main()
