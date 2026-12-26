"""Mobile word lookup on a local site, with no speech or remote services."""
import os
import re
import threading
import time
from http.server import ThreadingHTTPServer

from playwright.sync_api import sync_playwright
from reader import SAMPLE, StaticSite


def lookup(browser, url):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True,
                              is_mobile=True, reduced_motion='reduce', permissions=[])
    ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    ctx.add_init_script("""
        window.spoken = [];
        Object.defineProperty(window, 'speechSynthesis', {value: {
            getVoices: () => [], cancel() {},
            speak(u) { spoken.push(u.text); queueMicrotask(() => u.onend?.()); }
        }});
        window.WebSocket = class { constructor() { throw Error('Unexpected connection'); } };
    """)
    pg = ctx.new_page()
    pg.set_default_timeout(5000)
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    queries = []
    api = 'https://freedictionaryapi.com/api/v1/entries/en/'

    def dictionary(route):
        queries.append((route.request.method, route.request.url))
        entries = []
        if route.request.url == api + 'graphene?translations=false':
            entries = [{'pronunciations': [{'type': 'ipa', 'text': '/ˈɡræfiːn/', 'tags': ['US']}]}]
        route.fulfill(headers={'Access-Control-Allow-Origin': '*'}, json={
            'entries': entries, 'source': {'url': 'https://en.wiktionary.org/wiki/graphene'}
        })

    pg.route('https://freedictionaryapi.com/**', dictionary)

    def until(expression):
        deadline = time.monotonic() + 5
        while not pg.evaluate(expression):
            assert time.monotonic() < deadline, expression
            pg.wait_for_timeout(50)

    touch = ctx.new_cdp_session(pg)
    pg.goto(url)
    pg.locator('.start').tap()
    sky = pg.locator('.line[data-index="0"] .word').filter(has_text=re.compile('^sky$', re.I))
    popup = pg.locator('#pronunciation')

    def hold(word, dx=0, dy=0):
        word.scroll_into_view_if_needed()
        box = word.bounding_box()
        x, y = box['x'] + box['width']/2, box['y'] + box['height']/2
        for i in range(9 if dx or dy else 1):
            touch.send('Input.dispatchTouchEvent', {
                'type': 'touchMove' if i else 'touchStart',
                'touchPoints': [{'x': x + dx*i/8, 'y': y + dy*i/8}]
            })
            if dx or dy:
                pg.wait_for_timeout(16)
        pg.wait_for_timeout(650)
        if dx or dy:
            assert popup.is_hidden()
        touch.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})

    def check_sky():
        hold(sky)
        popup.wait_for(state='visible')
        pg.locator('#lookupResult').filter(has_text=re.compile(r'/[^/]+/')).wait_for()
        text = popup.inner_text()
        assert 'sky' in text.lower() and re.search(r'/[^/\n]+/', text), text
        assert pg.evaluate('spoken') == []

    def dismiss():
        pg.touchscreen.tap(5, 85)
        popup.wait_for(state='hidden')

    pg.locator('.line[data-index="1"] .word').first.tap()
    pg.wait_for_selector('.selected[data-index="1"]')
    check_sky()
    assert pg.locator('.selected').get_attribute('data-index') == '1'
    dismiss()
    sky.tap()
    pg.wait_for_selector('.selected[data-index="0"]')
    sky.tap()
    assert popup.is_hidden() and pg.evaluate('spoken') == []
    pg.locator('#demo').tap()
    assert pg.evaluate('spoken') == [SAMPLE['lines'][0]]

    before = pg.locator('#lines').evaluate('el => el.scrollTop')
    hold(sky, dy=-110)
    assert pg.locator('#lines').evaluate('el => el.scrollTop') > before
    assert popup.is_hidden()
    hold(sky, dx=-95)
    pg.wait_for_selector('.selected[data-index="20"]')
    assert popup.is_hidden()

    pg.keyboard.press('ArrowLeft')
    until('async () => (await library.get(history.state.reader)).cursor === 0')
    until('navigator.serviceWorker.controller !== null')
    ctx.set_offline(True)
    pg.reload()
    pg.wait_for_selector('.selected[data-index="0"]')
    check_sky()
    dismiss()
    ctx.set_offline(False)
    pg.evaluate("library.add({bookname:'Lookup', lines:['Graphene and qubit.', 'Read.']})")
    pg.locator('#back').tap()
    pg.locator('article').filter(has_text='Lookup').locator('.start').tap()
    result = pg.locator('#lookupResult')
    online = pg.locator('#onlineLookup')
    words = pg.locator('.line .word')
    hold(words.filter(has_text=re.compile('^read$', re.I)))
    result.wait_for()
    assert len(re.findall(r'/[^/\n]+/', result.inner_text())) >= 2
    dismiss()

    hold(words.filter(has_text='Graphene'))
    online.wait_for()
    assert queries == []
    online.tap()
    result.filter(has_text='fiːn').wait_for()
    assert queries == [('GET', api + 'graphene?translations=false')]
    dismiss()

    hold(words.filter(has_text='qubit'))
    online.wait_for()
    assert len(queries) == 1
    online.tap()
    result.filter(has_text='在线词典也没有音标').wait_for()
    assert queries[-1] == ('GET', api + 'qubit?translations=false') and len(queries) == 2
    dismiss()
    assert pg.evaluate('spoken') == []
    assert not errors, errors
    ctx.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), StaticSite) as site, sync_playwright() as p:
        threading.Thread(target=site.serve_forever, daemon=True).start()
        browser = p.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        lookup(browser, 'http://127.0.0.1:%d/' % site.server_port)
        browser.close()
        site.shutdown()
        print('Lookup test passed')
