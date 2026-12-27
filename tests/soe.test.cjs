// node --test tests/soe.test.cjs
// The VM only exposes an in-memory WebSocket stand-in. No cloud calls are made.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto, createHmac } = require('node:crypto');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const script = new vm.Script(readFileSync(require.resolve('../tencent.js'), 'utf8'));
const sample = {
  appid: '1234567890',
  secretId: 'dummy-id',
  secretKey: 'dummy-key',
  text: "We're at 95.3% + 2 & café",
  pcm: new Int16Array([100, -1, 256, -300, 100]).subarray(1, 4),
};
const score = {
  PronAccuracy: 83, PronFluency: 0.92, PronCompletion: 1,
  Words: [{ Word: 'test', PhoneInfos: [{ Phone: 't', PronAccuracy: 93 }] }],
};

function setup(overrides = {}, options = {}) {
  const ready = Promise.withResolvers();
  const timers = new Set();
  const sockets = [];
  const controller = new AbortController();
  class MockSocket {
    constructor(url) {
      if (options.rejectConnection) throw new Error(url);
      this.url = url;
      this.sent = [];
      this.closed = false;
      sockets.push(this);
      ready.resolve(this);
    }
    message(data) {
      this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) });
    }
    send(data) {
      if (options.rejectUpload) throw new Error(this.url);
      this.sent.push(data);
    }
    close() {
      this.closed = true;
      this.onclose?.();
    }
  }
  const window = { crypto: options.crypto ?? webcrypto, WebSocket: MockSocket };
  script.runInNewContext({
    window, TextEncoder, DOMException, Int16Array, btoa,
    setTimeout(callback, ms) {
      const timer = { callback, ms };
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); },
  });
  const request = window.soe.assess({ ...sample, signal: controller.signal, ...overrides });
  return {
    request, sockets, controller, timers,
    connect: () => Promise.race([ready.promise, request]),
    timeout() {
      assert.equal(timers.size, 1);
      const [timer] = timers;
      assert.ok(timer.ms > 0);
      timer.callback();
    },
  };
}

function verifiedParams(url) {
  const params = new URLSearchParams(url.searchParams);
  const signature = params.get('signature');
  params.delete('signature');
  params.sort();
  const original = url.host + url.pathname + '?' +
    [...params].map(([k, v]) => k + '=' + v).join('&');
  assert.equal(signature, createHmac('sha1', sample.secretKey).update(original).digest('base64'));
  return Object.fromEntries(params);
}

test('STS credentials sign unescaped, sorted parameters and encode each query value once', async () => {
  const token = 'tmp+/=&%';
  const ctx = setup({ token });
  const ws = await ctx.connect();
  const url = new URL(ws.url);
  assert.equal(url.protocol, 'wss:');
  assert.equal(url.host, 'soe.cloud.tencent.com');
  assert.equal(url.pathname, '/soe/api/' + sample.appid);
  assert.ok(!ws.url.includes(sample.secretKey));
  assert.match(ws.url, /token=tmp%2B%2F%3D%26%25/);
  assert.match(ws.url, /%20at%2095.3%25%20%2B%202%20%26%20caf%C3%A9/);
  assert.match(ws.url, /&signature=[^&]+%3D$/);

  const { timestamp, expired, nonce, voice_id, ...rest } = verifiedParams(url);
  assert.deepEqual(rest, {
    secretid: sample.secretId, token, voice_format: '0', server_engine_type: '16k_en',
    eval_mode: '1', rec_mode: '1', text_mode: '0', score_coeff: '2.0',
    ref_text: '{::cmd{F_P2L=true}}' + sample.text, sentence_info_enabled: '0',
  });
  assert.match(voice_id, /^[\da-f-]{36}$/i);
  assert.match(nonce, /^[1-9]\d{0,9}$/);
  assert.ok(Math.abs(Date.now() / 1000 - Number(timestamp)) < 10);
  assert.ok(+expired > +timestamp && +expired - +timestamp <= 300);

  // The native open event is not Tencent's authentication acknowledgement.
  ws.onopen?.();
  assert.equal(ws.sent.length, 0);
  ws.message({ code: 0, voice_id });
  assert.equal(ws.sent.length, 2);
  assert.deepEqual(Buffer.from(ws.sent[0].buffer, ws.sent[0].byteOffset, ws.sent[0].byteLength),
    Buffer.from([255, 255, 0, 1, 212, 254]));
  assert.deepEqual(JSON.parse(ws.sent[1]), { type: 'end' });
  ws.message({ code: 0, result: score, final: 1 });
  assert.deepEqual(structuredClone(await ctx.request), score);
  assert.equal(ws.closed, true);
  assert.equal(ctx.timers.size, 0);
});

test('signs the full text in sentence or paragraph mode at each word limit', async () => {
  const result = { ...score, SuggestedScore: 83, Words: [{ Word: 'last', PronAccuracy: 83, MatchTag: 0 }] };
  for (const [count, mode] of [[1, '1'], [30, '1'], [31, '2'], [120, '2']]) {
    const text = 'word '.repeat(count - 1) + 'last.';
    const ctx = setup({ text: '  ' + text + '\n' });
    const ws = await ctx.connect();
    const params = verifiedParams(new URL(ws.url));
    assert.equal(params.eval_mode, mode);
    assert.equal(params.rec_mode, '1');
    assert.equal(params.ref_text, mode === '1' ? '{::cmd{F_P2L=true}}' + text : text);
    ws.message({ code: 0 });
    ws.message({ code: 0, result, final: 1 });
    assert.deepEqual(structuredClone(await ctx.request), result);
    assert.equal(ctx.sockets.length, 1);
    assert.equal(ws.sent.length, 2);
  }
});

test('subaccount credentials omit token, resolve the last result on a separate final marker', async () => {
  const ctx = setup({ token: ' ', text: 'word  \t\n'.repeat(30), pcm: new Int16Array(16000 * 60) });
  const ws = await ctx.connect();
  const params = new URL(ws.url).searchParams;
  assert.equal(params.has('token'), false);
  assert.equal(params.get('eval_mode'), '1');
  ws.message({ code: 0 });
  ws.message({ code: 0, result: { PronAccuracy: 23 }, final: 0 });
  ws.message({ code: 0, result: JSON.stringify(score) });
  assert.equal(ws.closed, false);
  ws.message({ code: 0, final: 1 });
  assert.deepEqual(structuredClone(await ctx.request), score);
  assert.equal(ws.sent.length, 2);
});

test('crypto problems do not open the socket or expose key material', async () => {
  const failingCrypto = {
    randomUUID: () => webcrypto.randomUUID(),
    getRandomValues: array => webcrypto.getRandomValues(array),
    subtle: { importKey: async () => { throw new Error(sample.secretKey); } },
  };
  for (const crypto of [{}, failingCrypto]) {
    const ctx = setup({}, { crypto });
    await assert.rejects(ctx.request, e => /浏览器/.test(e.message) && !e.message.includes(sample.secretKey));
    assert.equal(ctx.sockets.length, 0);
    assert.equal(ctx.timers.size, 0);
  }
});

test('input errors and early cancellation make no connection', async () => {
  for (const [fields, message] of [
    [{ appid: '1?x' }, /AppID/], [{ secretKey: ' ' }, /SecretKey/],
    [{ text: '' }, /120/], [{ text: '  \t\n' }, /120/], [{ text: 'word '.repeat(121) }, /120/],
    [{ pcm: new Int16Array(0) }, /录音/], [{ pcm: new Uint8Array(1) }, /录音/],
    [{ pcm: new Int16Array(60 * 16000 + 1) }, /60/],
    [{ text: 'word '.repeat(31), pcm: new Int16Array(60 * 16000 + 1) }, /60/],
    [{ signal: AbortSignal.abort() }, { name: 'AbortError' }],
  ]) {
    const ctx = setup(fields);
    await assert.rejects(ctx.request, message);
    assert.equal(ctx.sockets.length, 0);
    assert.equal(ctx.timers.size, 0);
  }
});

test('abort during signing, handshake or evaluation cleans up and prevents later uploads', async () => {
  for (const stage of ['sign', 'handshake', 'result']) {
    const ctx = setup();
    const ws = stage === 'sign' ? null : await ctx.connect();
    if (stage === 'result') ws.message({ code: 0 });
    ctx.controller.abort(new Error(sample.secretKey));
    await assert.rejects(ctx.request, { name: 'AbortError', message: '评测已取消。' });
    assert.equal(ctx.timers.size, 0);
    if (ws) {
      assert.equal(ws.closed, true);
      ws.message({ code: 0 });
      assert.equal(ws.sent.length, stage === 'result' ? 2 : 0);
    } else {
      assert.equal(ctx.sockets.length, 0);
    }
  }
});

test('protocol errors are localized and do not reveal server or WebSocket details', async () => {
  for (const [authenticated, data, message] of [
    [false, { code: 4002, message: sample.secretKey }, /鉴权/],
    [false, { code: 4004 }, /额度/],
    [true, { code: 4103 }, /词典/],
    [true, { code: 4105 }, /人声/],
    [true, { code: 9999, message: sample.secretKey }, /失败/],
    [true, 'broken JSON', /有效评测结果/],
    [true, { code: 0, result: '{bad json', final: 1 }, /有效评测结果/],
    [true, { code: 0, result: {}, final: 1 }, /有效评测结果/],
    [true, { code: 0, final: 1 }, /有效评测结果/],
  ]) {
    const ctx = setup();
    const ws = await ctx.connect();
    if (authenticated) ws.message({ code: 0 });
    ws.message(data);
    await assert.rejects(ctx.request, e => message.test(e.message) && !e.message.includes(sample.secretKey));
    assert.equal(ws.sent.length, authenticated ? 2 : 0);
    assert.equal(ws.closed, true);
    assert.equal(ctx.timers.size, 0);
  }
});

test('both timeouts, failed connections and failed sends reject and release resources', async () => {
  for (const stage of ['connect', 'send', 'error', 'close', 'handshake-timeout', 'score-timeout']) {
    const ctx = setup({}, { rejectConnection: stage === 'connect', rejectUpload: stage === 'send' });
    if (stage !== 'connect') {
      const ws = await ctx.connect();
      if (stage === 'send' || stage === 'score-timeout') ws.message({ code: 0 });
      if (stage === 'error') ws.onerror(new Error(ws.url));
      if (stage === 'close') ws.onclose({ reason: ws.url });
      if (stage.endsWith('timeout')) ctx.timeout();
      assert.equal(ws.closed, true);
    }
    const message = stage.endsWith('timeout') ? /超时/ : /连接中断/;
    await assert.rejects(ctx.request, e => message.test(e.message) && !e.message.includes(sample.secretId));
    assert.equal(ctx.timers.size, 0);
  }
});
