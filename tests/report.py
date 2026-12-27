"""Exercise the reader and detailed reports with local, scripted speech assessments."""
import json
import os
import threading
from http.server import ThreadingHTTPServer

from playwright.sync_api import sync_playwright
from reader import StaticSite


SENTENCE = 'We think the model needs more data.'
PARAGRAPH = ('More training data improves the results when the new examples cover a broader '
             'range of speakers and everyday situations than the examples we used in our '
             'first small experiment with volunteers.')
OLD_LINE = 'An earlier recording.'

# Use the production request/signing and playback paths without touching a microphone,
# a network socket, a TTS voice or the user's speakers.
MOCK = r"""
window.requests = [];
window.demoCalls = [];
window.played = [];
Object.defineProperty(window, 'speechSynthesis', {value: {
    getVoices: () => [], cancel() {},
    speak(u) { demoCalls.push(u.text); queueMicrotask(() => u.onend?.()); }
}});
window.WebSocket = class {
    constructor(url) {
        const params = new URL(url).searchParams;
        const text = params.get('ref_text').replace(/^(?:\{::cmd\{[^{}]*\}\}\s*)+/, '');
        requests.push([params.get('eval_mode'), text]);
        queueMicrotask(() => this.emit({code:0}));
    }
    emit(data) { this.onmessage?.({data:JSON.stringify(data)}); }
    send(data) {
        if (typeof data !== 'string') return;
        const result = window.nextResult;
        window.nextResult = null;
        queueMicrotask(() => this.emit({code:0, final:1, result}));
    }
    close() {}
};
const makeUrl = URL.createObjectURL.bind(URL);
URL.createObjectURL = blob => {
    if (blob.type === 'audio/wav') window.wavBytes = blob.size;
    return makeUrl(blob);
};
window.Audio = class {
    async play() { played.push(wavBytes); queueMicrotask(() => this.onended?.()); }
    pause() {}
};
"""


def assessment(line, weak_score=48):
    paragraph = line == PARAGRAPH
    words = []
    start = 100
    for index, word in enumerate(line.lower().rstrip('.').split()):
        if paragraph and index == 2:
            start += 900
        entry = dict(Word=word, ReferenceWord=f'{word}_{index}', MatchTag=0,
                     PronAccuracy=94, PronFluency=0.91, MemBeginTime=start,
                     MemEndTime=start+320, PhoneInfos=[])
        phones = []
        if word == 'think':
            entry.update(PronAccuracy=55, PronFluency=0.71)
            phones = [('th', 'th', weak_score), ('ih', 'i', 88), ('ng', 'n', 92), ('k', 'k', 85)]
        if word == 'needs':
            entry.update(PronAccuracy=65, PronFluency=0.76)
            phones = [('n', 'n', 88), ('iy', 'ee', 86), ('d', 'd', 83), ('z', 's', 59)]
        for i, (phone, letters, score) in enumerate(phones):
            entry['PhoneInfos'].append(dict(Phone=phone, ReferenceLetter=letters,
                                            PronAccuracy=score, MatchTag=0,
                                            MemBeginTime=start+i*80, MemEndTime=start+(i+1)*80))
        words.append(entry)
        start += 320
    return dict(SuggestedScore=83 if paragraph else 71, PronAccuracy=88 if paragraph else 70,
                PronCompletion=1, PronFluency=0.71 if paragraph else 0.86, Words=words)


def reports(browser, url):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True,
                              has_touch=True, reduced_motion='reduce', permissions=[],
                              service_workers='block')
    ctx.route('**/*', lambda route: route.continue_() if route.request.url.startswith(url)
              else route.abort())
    ctx.add_init_script(MOCK)
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda error: errors.append(str(error)))
    pg.set_default_timeout(7000)
    pg.goto(url)
    pg.click('#import')
    pg.set_input_files('#file', {
        'name': 'reports.json', 'mimeType': 'application/json',
        'buffer': json.dumps({'bookname': 'Reports', 'lines': [SENTENCE, PARAGRAPH, OLD_LINE]}).encode()
    })
    pg.locator('article').filter(has_text='Reports').locator('.start').tap()
    pg.evaluate("""() => {
        window.createRecorder = () => ({
            open: async () => {},
            start: handlers => {window.mic = handlers},
            close: () => {window.mic = null},
            cancel: () => {window.mic = null}
        });
    }""")
    pg.click('#record')
    pg.fill('#appid', '123456')
    pg.fill('#secretId', 'fakeID')
    pg.fill('#secretKey', 'fakeSecret')
    pg.click('#preferences button.primary')

    def speak(text, weak_score=48):
        pg.wait_for_function('!!window.mic')
        pg.evaluate("""([result, seconds]) => {
            window.nextResult = result;
            const input = window.mic;
            window.mic = null;
            input.onSpeech();
            input.onFinish(new Int16Array(16000 * seconds));
        }""", [assessment(text, weak_score), 12 if text == PARAGRAPH else 3])

    def progress():
        return pg.evaluate('library.get(history.state.reader)')

    speak(SENTENCE)
    pg.wait_for_selector('#score.retry')
    assert '详细报告' in pg.inner_text('#score')
    assert 'θ' in pg.inner_text('.dock') and 'needs' not in pg.inner_text('.dock')
    marked = pg.locator('.selected em, .selected mark').all_text_contents()
    assert marked in (['th'], ['think']), marked
    pg.click('#score')
    pg.click('#issues')
    rows = pg.locator('#feedback details')
    assert rows.count() == 2
    assert 'think' in rows.first.locator('summary').inner_text()
    assert 'θ' in rows.first.inner_text() and '48' in rows.first.inner_text()
    assert 'needs' in rows.last.locator('summary').inner_text()
    if not rows.last.evaluate('el => el.open'):
        rows.last.locator('summary').tap()
    assert '59' in rows.last.inner_text() and 'z' in rows.last.inner_text()
    pg.click('#everything')
    assert rows.count() == 7
    assert all(word.lower() in row.locator('summary').inner_text().lower()
               for word, row in zip(SENTENCE.rstrip('.').split(), rows.all()))

    # Report replay must use all three seconds of PCM, independent of word timings.
    pg.click('#reportReplay')
    assert pg.evaluate('played') == [44 + 3 * 16000 * 2]
    assert pg.evaluate('!window.mic')
    pg.click('#retry')
    speak(SENTENCE, 52)
    pg.locator('#wave').wait_for()
    assert pg.evaluate('!!window.mic')
    assert pg.evaluate('demoCalls') == []
    assert progress()['scores']['0']['attempts'] == 2
    pg.click('#skip')
    pg.wait_for_selector('.selected[data-index="1"]')
    assert not progress()['scores']['0']['passed']
    speak(PARAGRAPH)
    pg.wait_for_selector('#score.pass')
    pg.click('#score')
    pg.click('#issues')
    assert '0.9' in pg.inner_text('#panel')
    pg.click('#everything')
    assert rows.count() == 31
    assert pg.evaluate('requests') == [['1', SENTENCE], ['1', SENTENCE], ['2', PARAGRAPH]]
    assert progress()['read'] == [0, 1]
    pg.click('#dismiss')
    pg.locator('.line[data-index="0"]').tap()
    pg.wait_for_function('async () => (await library.get(history.state.reader)).cursor === 0')
    # Previous releases saved only word-level marks and accuracy. Seed one old
    # report next to the new reports, without creating any additional recordings.
    old = dict(score=72, passed=False, lastPassed=False, threshold=75, accuracy=77,
               completion=100, fluency=None, recordedAt=1700000000000,
               words=[dict(word='an', mark=0, score=95), dict(word='earlier', mark=0, score=56),
                      dict(word='recording', mark=0, score=80)])
    pg.evaluate('result => library.update(history.state.reader, {mark:{index:2, read:true, result}})', old)
    pg.reload()
    pg.click('#score')
    pg.click('#issues')
    assert 'θ' in rows.first.inner_text() and '52' in rows.first.inner_text()
    replay = pg.locator('#reportReplay')
    assert replay.is_hidden() or replay.is_disabled()
    pg.click('#dismiss')
    pg.locator('.line[data-index="2"]').tap()
    pg.click('#score')
    pg.click('#everything')
    assert rows.count() == 3
    assert 'earlier' in rows.nth(1).inner_text() and '56' in rows.nth(1).inner_text()
    report = pg.inner_text('#panel')
    assert '旧版' in report
    assert all(value not in report for value in ('NaN', 'undefined', 'null'))
    assert pg.evaluate('requests') == []
    assert not errors, errors
    ctx.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), StaticSite) as site, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
        threading.Thread(target=site.serve_forever, daemon=True).start()
        try:
            reports(browser, 'http://127.0.0.1:%d/' % site.server_port)
        finally:
            browser.close()
            site.shutdown()
        print('Report test passed')
