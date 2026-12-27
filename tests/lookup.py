"""Mobile IPA lookup with real local pronunciation assets and disposable browser data."""
import os
import re
import threading
from http.server import ThreadingHTTPServer
from urllib.parse import unquote

from playwright.sync_api import sync_playwright
from reader import SAMPLE, StaticSite


PRIVATE_LESSON = {
    'bookname': 'Private lesson',
    'lines': ['Study these terms.', 'The females and women.', 'Try embeddings and softmax.',
              'Try initialization.', 'One voxel.', 'Try backpropagation.', 'I read about AI.']
}


def lookup(browser, url):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True,
                              is_mobile=True, reduced_motion='reduce', permissions=[])
    errors = []

    def intercept(route):
        req = route.request
        path = unquote(req.url).lower()
        if (not req.url.startswith(url) or req.method != 'GET' or req.post_data or
                req.header_value('authorization') or
                any(w in path for w in ['private lesson', 'embeddings', 'initialization', 'voxel'])):
            errors.append('Expected only local static assets, without lesson data or credentials')
            return route.abort()
        return route.continue_()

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
    pg.set_default_timeout(8000)
    pg.on('pageerror', lambda e: errors.append(str(e)))
    touch = ctx.new_cdp_session(pg)
    pg.goto(url)
    pg.locator('.start').tap()
    popup = pg.locator('#pronunciation')
    result = pg.locator('#lookupResult')
    credit = pg.locator('#lookupCredit')

    def token(word):
        return pg.locator('.line .word').filter(has_text=re.compile('^' + re.escape(word) + '$'))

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

    def check_word(word, source, ipa, *, predicted=False):
        selected = pg.locator('.selected').get_attribute('data-index')
        hold(token(word))
        result.filter(has_text=re.compile(r'/[^/\n]+/')).wait_for()
        assert pg.locator('#lookupWord').inner_text() == word
        assert result.inner_text().count('/') == 2, 'Expected one pronunciation'
        assert ipa in result.inner_text(), (word, result.inner_text())
        assert credit.is_visible()
        label = credit.inner_text()
        assert source in label and ('推测' in label) == predicted, (word, label)
        assert credit.evaluate("""el => {
            const r = el.getBoundingClientRect();
            return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
        }"""), (word, 'Source label outside viewport')
        assert pg.locator('.selected').get_attribute('data-index') == selected
        assert not errors, errors

    def dismiss(outside=False):
        if outside:
            pg.touchscreen.tap(5, 85)
        else:
            pg.locator('#closeLookup').tap()
        popup.wait_for(state='hidden')

    pg.locator('#settings').tap()
    pg.locator('#preferences').wait_for()
    assert pg.locator('#deepseekKey, #rememberDeepSeek, #configureLookup').count() == 0
    pg.locator('#dismiss').tap()
    pg.locator('#sheet').wait_for(state='hidden')

    # No prior lookup. The installed app must be able to load its dictionary offline.
    pg.wait_for_function('navigator.serviceWorker.controller !== null', timeout=15000)
    ctx.set_offline(True)
    pg.reload()
    pg.locator('.line[data-index="1"] .word').first.tap()
    pg.wait_for_selector('.selected[data-index="1"]')
    check_word('sky', '词典', 'skaɪ')
    dismiss(outside=True)
    sky = token('sky')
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

    ctx.set_offline(False)
    pg.evaluate('book => library.add(book)', PRIVATE_LESSON)
    pg.locator('#back').tap()
    pg.locator('article').filter(has_text=PRIVATE_LESSON['bookname']).locator('.start').tap()
    pg.wait_for_selector('.selected[data-index="0"]')
    check_word('females', '词典', 'meɪlz')
    assert 'fi' in result.inner_text() and 'fɛ' not in result.inner_text()
    dismiss()
    check_word('women', '词典', 'wɪm')
    dismiss()
    check_word('embeddings', '词形', 'bɛdɪŋz', predicted=True)
    dismiss()
    check_word('softmax', '复合词', 'mæks', predicted=True)
    dismiss()
    check_word('initialization', '拼读', 'zeɪʃən', predicted=True)
    dismiss()
    check_word('read', '内置修正', 'ɹid')
    dismiss()
    check_word('AI', '缩写', 'eɪ', predicted=True)
    dismiss()

    # New words and repeat lookups should preserve the source labels offline.
    ctx.set_offline(True)
    pg.reload()
    pg.wait_for_selector('.selected[data-index="0"]')
    check_word('voxel', '专业词修正', 'vɑksəl')
    dismiss()
    check_word('backpropagation', '专业词修正', 'bæk')
    pg.keyboard.press('Escape')
    popup.wait_for(state='hidden')
    check_word('embeddings', '词形', 'bɛdɪŋz', predicted=True)
    dismiss()
    assert pg.evaluate('async () => (await library.get(history.state.reader)).read') == []
    assert pg.evaluate('spoken') == []
    assert not errors, errors
    ctx.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), StaticSite) as site, sync_playwright() as p:
        threading.Thread(target=site.serve_forever, daemon=True).start()
        browser = p.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        try:
            lookup(browser, 'http://127.0.0.1:%d/' % site.server_port)
        finally:
            browser.close()
            site.shutdown()
        print('Lookup test passed')
