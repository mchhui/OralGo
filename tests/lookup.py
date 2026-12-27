"""Mobile IPA lookup. Only the local test site is allowed to receive real requests."""
import json
import os
import re
import threading
from http.server import ThreadingHTTPServer

from playwright.sync_api import sync_playwright
from reader import SAMPLE, StaticSite


API = 'https://api.deepseek.com/chat/completions'
TEST_KEY = 'sk-' + 'testonly' * 4
IPA = {
    'sky': ['/skaɪ/'],
    'read': ['/riːd/', '/rɛd/'],
    'reads': ['/riːdz/'],
    'qubit': ['/ˈkjuːbɪt/'],
}


def lookup(browser, url):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True,
                              is_mobile=True, reduced_motion='reduce', permissions=[])
    errors, queries = [], []
    cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type'}

    def intercept(route):
        req = route.request
        payload = req.post_data or ''
        if TEST_KEY in req.url or TEST_KEY in payload:
            errors.append('Credential in request URL or body')
            return route.abort()
        if req.url.startswith(url):
            if '/assets/ipa/' in req.url or TEST_KEY in str(req.headers):
                errors.append('Unexpected local dictionary or credential sent to site')
                return route.abort()
            return route.continue_()
        if req.url != API or req.method not in ('OPTIONS', 'POST'):
            errors.append('Unexpected destination or HTTP method')
            return route.abort()
        if req.method == 'OPTIONS':
            return route.fulfill(status=204, headers=cors)
        if req.header_value('authorization') != 'Bearer ' + TEST_KEY:
            errors.append('Wrong authorization header')
            return route.abort()
        messages = req.post_data_json['messages']
        words = [msg['content'] for msg in messages if msg['role'] == 'user']
        private = ('Private lesson', 'I read about the sky.', 'She reads about a qubit.', SAMPLE['lines'][0])
        if len(words) != 1 or words[0] not in IPA or any(text in payload for text in private):
            errors.append('Expected a single unmodified word')
            return route.abort()
        word = words[0]
        queries.append(word)
        if word == 'qubit' and queries.count(word) == 1:
            # An upstream error can echo a credential. Never surface its raw text.
            return route.fulfill(status=429, headers=cors, json={'error': {'message': TEST_KEY}})
        content = json.dumps({'ipa': IPA[word]}, ensure_ascii=False)
        if word == 'qubit' and queries.count(word) == 2:
            content = 'not valid JSON'
        route.fulfill(headers=cors, json={'choices': [{'message': {'content': content}}]})

    ctx.route('**/*', intercept)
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
    pg.on('pageerror', lambda e: errors.append(str(e).replace(TEST_KEY, '[redacted]')))
    pg.on('console', lambda msg: errors.append('Credential in console') if TEST_KEY in msg.text else None)

    touch = ctx.new_cdp_session(pg)
    pg.goto(url)
    pg.locator('.start').tap()
    popup = pg.locator('#pronunciation')
    result = pg.locator('#lookupResult')
    configure = pg.locator('#configureLookup')
    key = pg.locator('#deepseekKey')
    remember = pg.locator('#rememberDeepSeek')

    def token(word):
        return pg.locator('.line .word').filter(has_text=re.compile('^' + re.escape(word) + '$'))

    sky = token('sky')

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

    def check_word(word, *, cached):
        start = len(queries)
        hold(token(word))
        result.filter(has_text=IPA[word][0]).wait_for()
        assert all(ipa in result.inner_text() for ipa in IPA[word])
        assert word in popup.inner_text() and configure.is_hidden()
        assert queries[start:] == ([] if cached else [word])
        assert pg.evaluate('spoken') == []

    def dismiss(outside=False):
        if outside:
            pg.touchscreen.tap(5, 85)
        else:
            pg.locator('#closeLookup').tap()
        popup.wait_for(state='hidden')

    def configure_key(*, persist):
        configure.tap()
        key.wait_for()
        assert key.get_attribute('type') == 'password'
        assert not key.input_value() and not remember.is_checked()
        key.fill(TEST_KEY)
        if persist:
            remember.check()
        pg.locator('#preferences button.primary').tap()
        pg.locator('#sheet').wait_for(state='hidden')
        popup.wait_for(state='hidden')

    def check_privacy():
        assert not errors, errors
        assert pg.evaluate("""async key => {
            const values = [location.href, document.body.innerText,
                JSON.stringify(await library.list()), JSON.stringify(sessionStorage),
                JSON.stringify(localStorage)];
            for (const word of ['sky', 'read', 'reads', 'qubit']) {
                values.push(JSON.stringify(await oralData.getIPA(word)) || '');
            }
            for (const name of await caches.keys()) {
                for (const request of await (await caches.open(name)).keys()) {
                    if (request.url.includes('/assets/ipa/') ||
                        !request.url.startsWith(location.origin + '/')) return false;
                    values.push(request.url, request.headers.get('authorization') || '');
                }
            }
            return values.every(value => !value.includes(key));
        }""", TEST_KEY)

    def open_settings():
        pg.locator('#settings').tap()
        section = pg.locator('#deepseekSettings')
        if not section.evaluate('el => el.open'):
            section.locator('summary').tap()
        assert remember.is_checked()

    pg.locator('.line[data-index="1"] .word').first.tap()
    pg.wait_for_selector('.selected[data-index="1"]')
    hold(sky)
    configure.wait_for()
    assert not queries
    configure_key(persist=False)
    assert not queries
    check_word('sky', cached=False)
    assert pg.locator('.selected').get_attribute('data-index') == '1'
    dismiss(outside=True)
    check_word('sky', cached=True)
    dismiss()
    check_privacy()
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
    pg.wait_for_function('async () => (await library.get(history.state.reader)).cursor === 0')
    pg.wait_for_function('navigator.serviceWorker.controller !== null')
    ctx.set_offline(True)
    pg.reload()
    pg.wait_for_selector('.selected[data-index="0"]')
    check_word('sky', cached=True)
    dismiss()
    hold(token('dark'))
    configure.wait_for()
    check_privacy()
    ctx.set_offline(False)
    configure_key(persist=True)
    assert queries == ['sky']
    pg.evaluate("library.add({bookname:'Private lesson', lines:['I read about the sky.', 'She reads about a qubit.']})")
    pg.locator('#back').tap()
    pg.locator('article').filter(has_text='Private lesson').locator('.start').tap()
    pg.wait_for_selector('.selected[data-index="0"]')
    pg.reload()
    for word, cached in [('sky', True), ('read', False), ('reads', False), ('read', True)]:
        check_word(word, cached=cached)
        dismiss()

    # Neither rate limiting nor a malformed answer should enter the cache.
    for attempt in (1, 2):
        hold(token('qubit'))
        result.filter(has_text=re.compile('频繁|稍后|失败|重试|上限|无效|无法|异常|未|格式|没有|错误')).wait_for()
        assert queries.count('qubit') == attempt
        assert pg.evaluate('oralData.countIPA()') == 3
        assert not re.search(r'/[^/\n]+/', result.inner_text())
        check_privacy()
        dismiss()
    for word, cached in [('qubit', False), ('qubit', True), ('read', True)]:
        check_word(word, cached=cached)
        dismiss()

    # Clearing phonetics must leave the separately remembered API key intact.
    open_settings()
    confirmations = []

    def confirm(dialog):
        confirmations.append(dialog.type)
        dialog.accept()

    pg.once('dialog', confirm)
    pg.locator('#clearIPA').tap()
    assert confirmations == ['confirm']
    pg.locator('#ipaCount').filter(has_text='已缓存 0 个词').wait_for()
    pg.locator('#dismiss').tap()
    pg.reload()
    check_word('read', cached=False)
    dismiss()

    # Conversely, forgetting the key must leave the newly cached word available.
    open_settings()
    remember.uncheck()
    pg.locator('#preferences button.primary').tap()
    pg.locator('#sheet').wait_for(state='hidden')
    pg.reload()
    check_word('read', cached=True)
    dismiss()
    hold(token('reads'))
    configure.wait_for()
    assert queries == ['sky', 'read', 'reads', 'qubit', 'qubit', 'qubit', 'read']
    check_privacy()
    ctx.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), StaticSite) as site, sync_playwright() as p:
        threading.Thread(target=site.serve_forever, daemon=True).start()
        browser = p.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        lookup(browser, 'http://127.0.0.1:%d/' % site.server_port)
        browser.close()
        site.shutdown()
        print('Lookup test passed')
