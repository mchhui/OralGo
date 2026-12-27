"""Local smoke test. Only test doubles can provide audio and assessment results."""
import json
import os
import threading
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = json.loads((ROOT/'format/example.book.json').read_text(encoding='utf-8'))


class StaticSite(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, *args):
        pass


MOCK = """
window.createRecorder = () => ({
    open: async () => {},
    start: events => {window.mic = events},
    close: () => {window.mic = null},
    cancel: () => {window.mic = null}
});
// Exercise the actual request builder without sending audio or credentials.
window.calls = [];
window.WebSocket = class {
    constructor(url) {
        const params = new URL(url).searchParams;
        this.text = params.get('ref_text').replace('{::cmd{F_P2L=true}}', '');
        window.calls.push([params.get('eval_mode'), this.text]);
        queueMicrotask(() => this.emit({code:0}));
    }
    emit(data) { this.onmessage?.({data:JSON.stringify(data)}); }
    send(data) {
        if (typeof data !== 'string') return;
        window.respond = score => this.emit({code:0, final:1, result:{
            SuggestedScore:score, PronAccuracy:score, PronCompletion:1, PronFluency:0.8,
            Words:this.text.replace(/[.,]/g,'').split(' ').map((word,i)=>({
                Word:word, PronAccuracy:score, MatchTag: i === 0 && score<70 ? 3 : 0
            }))
        }});
    }
    close() {}
};
window.talk = () => {
    window.respond = null;
    window.mic.onSpeech();
    window.mic.onFinish(new Int16Array(8000));
};
void 0;
"""


def smoke(browser, url):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844},
                              has_touch=True, is_mobile=True, permissions=[])
    pg = ctx.new_page()
    pg.set_default_timeout(4500)
    errors = []
    pg.on('pageerror', lambda error: errors.append(str(error)))
    pg.goto(url)
    pg.wait_for_selector('#books .book')
    assert pg.evaluate("JSON.parse(document.querySelector('#sample').textContent)") == SAMPLE
    assert pg.locator('article').count() == 1
    assert not pg.evaluate("library.temporary")
    pg.click('.start')
    assert pg.locator('.line').count() == 20
    assert pg.locator('.selected').get_attribute('data-index') == '0'
    pg.locator('[data-index="2"]').click()
    assert pg.locator('.selected').get_attribute('data-index') == '2'
    touch = ctx.new_cdp_session(pg)
    def swipe(x, y, dx, dy):
        for i in range(9):
            touch.send('Input.dispatchTouchEvent', {
                'type':'touchStart' if i == 0 else 'touchMove',
                'touchPoints':[{'x':x + i*dx/8, 'y':y + i*dy/8}]
            })
            pg.wait_for_timeout(16)
        touch.send('Input.dispatchTouchEvent', {'type':'touchEnd', 'touchPoints':[]})
        pg.wait_for_timeout(420)
    swipe(140, 550, 12, -160)
    assert pg.locator('.selected').get_attribute('data-index') == '2'
    swipe(320, 460, -200, 10)
    assert pg.locator('.selected').get_attribute('data-index') == '20'
    swipe(60, 460, 220, 8)
    assert pg.locator('.selected').get_attribute('data-index') == '0'
    pg.click('#pages')
    pg.click('#grid button:last-child')
    assert pg.locator('.line').count() == 4
    pg.locator('[data-index="22"]').click()
    pg.click('#back')
    pg.wait_for_selector('#shelf')
    pg.reload()
    pg.click('.start')
    assert pg.locator('.selected').get_attribute('data-index') == '22'
    assert pg.evaluate('(async()=> (await library.list())[0].read.length)()') == 0
    pg.evaluate(MOCK)

    def talk(score=None):
        pg.evaluate('talk()')
        pg.wait_for_function('window.respond != null')
        if score is not None:
            pg.evaluate('score => respond(score)', score)

    pg.keyboard.press('ArrowLeft')
    pg.locator('[data-index="19"]').click()
    pg.click('#record')
    pg.fill('#appid','123456')
    pg.fill('#secretId','fakeID')
    pg.fill('#secretKey','fakeSecret')
    pg.click('#preferences button.primary')
    pg.wait_for_function('window.mic != null')
    talk(87)
    pg.wait_for_selector('[data-index="20"].selected')
    talk(55)
    pg.wait_for_selector('#score.retry')
    pg.wait_for_selector('em.poor')
    pg.click('#score')
    assert pg.locator('#feedback p').count() > 0
    pg.click('#retry')
    pg.wait_for_function('window.mic != null')
    talk(91)
    pg.wait_for_selector('[data-index="21"].selected')
    talk()
    pg.click('[data-index="22"]')
    pg.evaluate('respond(88)')
    pg.wait_for_selector('[data-index="21"] .done')
    pg.wait_for_timeout(1350)
    assert pg.locator('.selected').get_attribute('data-index') == '22'
    assert pg.locator('#score').is_hidden()
    pg.click('#record')
    progress = pg.evaluate('library.list()')[0]
    assert progress['cursor'] == 22 and progress['read'] == [19, 20, 21]
    assert progress['scores']['20']['attempts'] == 2
    assert progress['scores']['20']['bestScore'] == 91
    assert 'fakeSecret' not in pg.evaluate('JSON.stringify(localStorage)')
    assert 'fakeSecret' not in str(progress)
    pg.click('#back')
    pg.wait_for_selector('.more')
    pg.click('.more')
    pg.click('#reset')
    pg.click('#yes')
    pg.wait_for_selector('#sheet',state='hidden')
    assert not pg.evaluate('library.list()')[0]['read']

    def load(data):
        pg.set_input_files('#file', {'name': 'lesson.json','mimeType':'application/json',
                                     'buffer': json.dumps(data).encode()})
    pg.click('#import')
    load({'bookname':'foo','lines':['']})
    pg.wait_for_selector('#importError:not(:empty)')
    load(SAMPLE)
    pg.wait_for_function("document.querySelector('#importError').innerText.includes('书架')")
    lines = ['word '*(n-1)+'last.' for n in (30, 31, 1, 120, 121)]
    load({'bookname': '<b>Title</b>', 'lines': lines + ['Sentence.']*497})
    books = pg.locator('#books .book')
    books.nth(1).wait_for()
    assert books.first.locator('h2').inner_text() == '<b>Title</b>'
    assert books.first.locator('b').count() == 0
    books.first.locator('.start').click()
    pg.evaluate('window.calls = []')
    pg.click('#record')
    for i, mode in enumerate(['句子', '段落', '句子', '段落']):
        pg.wait_for_selector(f'[data-index="{i}"].selected')
        pg.wait_for_function('window.mic != null')
        assert mode in pg.inner_text('#status')
        talk(88)
    pg.wait_for_selector('[data-index="4"].selected')
    assert '120' in pg.inner_text('#status')
    assert pg.evaluate('window.mic === null')
    pg.click('#record')
    assert pg.evaluate('window.mic === null')
    assert pg.evaluate('window.calls') == [[m, line] for m, line in zip('1212', lines)]
    progress = pg.evaluate('library.list()')[0]
    assert progress['read'] == [0, 1, 2, 3]
    assert len(progress['scores']['3']['words']) == 120
    pg.click('#pages')
    assert pg.locator('#grid button').count() == 26
    pg.click('#grid button:last-child')
    assert pg.locator('.line').count() == 2
    pg.click('#back')
    books.first.locator('.more').click()
    pg.click('#remove')
    pg.click('#yes')
    pg.wait_for_selector('#sheet', state='hidden')
    assert pg.locator('article').count() == 1
    pg.evaluate('navigator.serviceWorker.ready.then(()=>true)')
    ctx.set_offline(True)
    pg.reload()
    pg.click('.start')
    pg.wait_for_selector('[data-index="0"].selected')
    pg.keyboard.press('ArrowRight')
    pg.wait_for_selector('[data-index="20"].selected')
    # Rendering is synchronous, but reloading before the cursor transaction commits can abort it.
    pg.wait_for_function('async () => (await library.get(history.state.reader)).cursor === 20')
    pg.reload()
    pg.wait_for_selector('[data-index="20"].selected')
    assert not errors, errors
    ctx.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1',0), StaticSite) as site, sync_playwright() as p:
        threading.Thread(target=site.serve_forever,daemon=True).start()
        browser = p.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        smoke(browser, 'http://127.0.0.1:%d/' % site.server_port)
        browser.close()
        site.shutdown()
        print('Reader smoke test passed')
