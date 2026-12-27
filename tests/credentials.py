"""Local opt-in credential and progress regression test using disposable data."""
import json
import os
import threading
from http.server import ThreadingHTTPServer
from uuid import uuid4

from playwright.sync_api import sync_playwright
from reader import MOCK, SAMPLE, StaticSite


def credentials(browser, url):
    ctx = browser.new_context(permissions=[], service_workers='block', accept_downloads=True)
    ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    ctx.add_init_script("window.WebSocket = class { constructor() { throw Error('Unexpected socket'); } }")
    pg = ctx.new_page()
    pg.set_default_timeout(5000)
    errors = []
    pg.on('pageerror', lambda _: errors.append('Page error'))
    pg.goto(url)
    pg.locator('.start').wait_for()
    pg.evaluate("""async () => library.update((await library.list())[0].id, {
        cursor: 2, mark: {index: 1, read: true, result: {score: 85, passed: true, words: []}}
    })""")
    fake = {key: 'test-' + uuid4().hex for key in ('secretId', 'secretKey', 'token')}
    fake['appid'] = str(uuid4().int)[:10]
    remember = pg.locator('#rememberTencent')
    form = pg.locator('#preferences')

    def verify(present=False, saved=False):
        # Compare inside the page so exceptions never print field contents.
        assert form.evaluate("""(form, [values, present]) => Object.entries(values)
            .every(([k, v]) => form.querySelector('#' + k).value === (present ? v : ''))""",
                             [fake, present]), 'Unexpected credential state'
        assert remember.is_checked() == saved

    def settings(present=False, saved=False):
        pg.locator('.start').wait_for()
        pg.click('#settings')
        if not pg.locator('#tencentSettings').evaluate('el => el.open'):
            pg.click('#tencentSettings summary')
        verify(present, saved)

    def apply(save, fill=True):
        if fill:
            form.evaluate("""(form, values) => {
                for (const [id, value] of Object.entries(values)) {
                    const input = form.querySelector('#' + id);
                    input.value = value;
                    input.dispatchEvent(new Event('input', {bubbles:true}));
                }
            }""", fake)
        remember.set_checked(save)
        form.locator('button.primary').click()
        form.wait_for(state='detached')

    def check_storage():
        assert pg.evaluate("""async values => {
            const books = await library.list();
            const data = JSON.stringify([books, localStorage, sessionStorage]);
            const [book] = books;
            return books.length === 1 && book.cursor === 2 && book.read.join() === '1'
                && book.scores[1].score === 85 && book.scores[1].passed
                && !Object.values(values).some(value => data.includes(value));
        }""", fake), 'Book, progress or storage isolation failed'

    settings()
    apply(False)
    check_storage()
    pg.reload()
    settings()
    apply(True)
    pg.reload()
    settings(present=True, saved=True)
    check_storage()
    legacy = pg.locator('#clearLegacyLookup')
    assert legacy.is_hidden()
    # Simulate an upgrade. A retired, unreadable secret must never be decrypted.
    pg.evaluate("""() => new Promise((resolve, reject) => {
        const req = indexedDB.open('oralgo-local');
        req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(['ipa','credentials'], 'readwrite');
            tx.objectStore('ipa').put(['/wrong/'], 'sky');
            tx.objectStore('credentials').put({obsolete:true}, 'deepseek');
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onabort = () => reject(tx.error);
        };
    })""")
    pg.reload()
    settings(present=True, saved=True)
    legacy.wait_for()
    pg.once('dialog', lambda dialog: dialog.dismiss())
    legacy.click()
    assert pg.evaluate('oralData.hasLegacyLookup()')
    pg.once('dialog', lambda dialog: dialog.accept())
    legacy.click()
    legacy.wait_for(state='hidden')
    assert not pg.evaluate('oralData.hasLegacyLookup()')
    pg.reload()
    settings(present=True, saved=True)
    check_storage()
    pg.click('#dismiss')
    pg.click('.more')
    with pg.expect_download() as item:
        pg.click('#export')
    assert json.loads(item.value.path().read_text(encoding='utf-8')) == SAMPLE
    pg.click('#dismiss')

    settings(present=True, saved=True)
    apply(False, fill=False)
    settings(present=True)
    pg.click('#dismiss')
    pg.evaluate(MOCK)
    pg.click('.start')
    pg.click('#record')
    pg.locator('#wave').wait_for()
    assert pg.evaluate('!!window.mic')
    pg.click('#record')
    pg.click('#back')
    pg.locator('.start').wait_for()
    pg.reload()
    settings()
    check_storage()

    apply(True)
    pg.reload()
    settings(present=True, saved=True)
    pg.click('#forget')
    pg.locator('#forget').wait_for(state='hidden')
    verify()
    pg.click('#dismiss')
    settings()
    pg.reload()
    settings()
    check_storage()
    assert not errors
    ctx.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), StaticSite) as site, sync_playwright() as p:
        threading.Thread(target=site.serve_forever, daemon=True).start()
        browser = p.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        try:
            credentials(browser, 'http://127.0.0.1:%d/' % site.server_port)
        finally:
            browser.close()
            site.shutdown()
        print('Credential test passed')
