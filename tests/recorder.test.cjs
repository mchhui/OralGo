// node --test tests/recorder.test.cjs
// 以合成音频驱动录音脚本，不会申请真实设备或访问网络。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const script = new vm.Script(readFileSync(require.resolve('../recorder.js'), 'utf8'));

function setup(rate = 48000, opts = {}) {
  const track = { enabled: true, stop() { this.readyState = 'ended'; } };
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const timers = new Set(), result = { speech: 0, errors: [], clips: [], levels: [] };
  const callbacks = {
    onLevel: level => result.levels.push(level),
    onSpeech: () => result.speech++,
    onFinish: pcm => result.clips.push(pcm),
    onError: error => result.errors.push(error)
  };
  let ctx, node, processor, time = 0, startupTimer;
  class AudioContext {
    constructor() {
      ctx = this;
      this.sampleRate = rate;
      this.state = 'suspended';
      this.audioWorklet = {
        async addModule(url) {
          if (!opts.worklet) throw new Error('Blocked by policy');
          vm.runInNewContext(await url.text(), {
            registerProcessor(name, cls) { processor = cls; },
            AudioWorkletProcessor: class { port = {}; }
          });
        }
      };
    }
    async resume() {
      if (opts.blocked) return new Promise(() => {});
      this.state = 'running';
    }
    async close() { this.state = 'closed'; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { return node = { connect() {}, disconnect() {} }; }
  }
  class AudioWorkletNode {
    constructor() {
      node = this;
      this.reader = new processor();
      this.reader.port.postMessage = data => this.port.onmessage?.({ data });
      this.port = { postMessage: () => this.reader.port.onmessage(), close() {} };
    }
    connect() {}
    disconnect() {}
  }
  const env = {
    navigator: { mediaDevices: { getUserMedia: opts.request || (async () => stream) } },
    AudioContext, AudioWorkletNode, Int16Array, DOMException, Blob,
    URL: { createObjectURL: blob => blob, revokeObjectURL() {} },
    setTimeout(fn) { startupTimer = fn; return fn; },
    clearTimeout(fn) { if (fn === startupTimer) startupTimer = null; },
    setInterval(fn) { timers.add(fn); return fn; },
    clearInterval(fn) { timers.delete(fn); },
    Date: { now: () => time }
  };
  env.window = env;
  script.runInNewContext(env);
  const rec = env.createRecorder();
  function feed(ms, amplitude = 0) {
    const length = Math.round(rate * ms / 1000);
    const samples = new Float32Array(length);
    if (amplitude) {
      for (let i = 0; i < length; i++) samples[i] = amplitude * Math.sin(440 * Math.PI * 2 * i / rate);
    }
    for (let i = 0; i < samples.length; i += 128) {
      const chunk = samples.subarray(i, i + 128);
      if (opts.worklet) node.reader.process([[chunk]]);
      else node.onaudioprocess?.({ inputBuffer: { getChannelData: () => chunk } });
    }
  }
  return {
    rec, callbacks, track, stream, timers, feed, result,
    context: () => ctx, node: () => node,
    wait(ms) { time += ms; timers.forEach(fn => fn()); },
    startupTimeout() { startupTimer(); }
  };
}

for (const rate of [16000, 44100, 48000]) {
  test('按声音起止剪切并输出 16 kHz 单声道 PCM，输入 ' + rate, async () => {
    const { rec, callbacks, feed, result, timers, track } = setup(rate);
    await rec.open();
    rec.start(callbacks);
    feed(80, 0.5);
    feed(1000, 0.001);
    assert.equal(result.speech, 0);
    feed(500, 0.25);
    feed(1300);
    feed(400, 0.1);
    feed(1780);
    assert.equal(result.speech, 1);
    assert.equal(result.clips.length, 0);
    feed(20);
    assert.equal(result.clips.length, 1);
    const [pcm] = result.clips;
    assert.ok(pcm instanceof Int16Array);
    assert.equal(pcm.length, (300 + 500 + 1300 + 400 + 200) * 16);
    assert.ok(Math.max(...pcm) > 8000);
    assert.ok(Math.min(...pcm) < -8000);
    assert.ok(result.levels.length && result.levels.every(x => x >= 0 && x <= 1));
    assert.deepEqual(result.errors, []);
    assert.equal(timers.size, 0);
    assert.equal(track.enabled, false);
    rec.close();
  });
}

test('Blob AudioWorklet 隔离旧消息，可配置停顿时间', async () => {
  const { rec, callbacks, feed, result, node } = setup(48000, { worklet: true });
  await rec.open();
  rec.start(callbacks);
  const old = node();
  feed(500, 0.1);
  rec.start({ ...callbacks, silenceMs: 800 });
  assert.equal(old.reader.process([[new Float32Array(128)]]), false);
  feed(500, 0.1);
  feed(900);
  assert.equal(result.clips.length, 1);
  assert.equal(result.clips[0].length, 700 * 16);
  rec.close();
});

test('无声超时、手动结束空录音、重复取消都不会提交', async () => {
  const { rec, callbacks, feed, result, track } = setup(16000);
  await rec.open();
  rec.start(callbacks);
  feed(30000, 0.001);
  rec.start(callbacks);
  rec.finish();
  rec.start(callbacks);
  feed(300, 0.1);
  rec.cancel();
  rec.cancel();
  rec.finish();
  assert.equal(result.clips.length, 0);
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0].message, /没有听到/);
  rec.start(callbacks);
  feed(500, 0.2);
  rec.finish();
  rec.finish();
  assert.equal(result.clips.length, 1);
  rec.close();
  rec.close();
  assert.equal(track.readyState, 'ended');
});

test('58 秒封顶并只提交一次', async () => {
  const { rec, callbacks, feed, result } = setup(16000);
  await rec.open();
  rec.start(callbacks);
  feed(59000, 0.1);
  assert.deepEqual(result.clips.map(pcm => pcm.length), [58 * 16000]);
  rec.close();
});

test('在权限对话框期间关闭，之后授权的流会立即释放', async () => {
  const permission = Promise.withResolvers();
  const { rec, track, stream, context } = setup(16000, { request: () => permission.promise });
  const ready = rec.open();
  assert.equal(rec.open(), ready);
  rec.close();
  await assert.rejects(ready, { name: 'AbortError' });
  permission.resolve(stream);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(track.readyState, 'ended');
  assert.equal(context().state, 'closed');
});

test('拒绝权限给出中文提示并关闭音频上下文', async () => {
  const { rec, context } = setup(16000, { request: async () => { throw new DOMException('', 'NotAllowedError'); } });
  await assert.rejects(rec.open(), /允许使用麦克风/);
  assert.equal(context().state, 'closed');
});

test('浏览器允许麦克风但未启动音频线程时释放设备', async () => {
  const { rec, context, startupTimeout, track } = setup(48000, { blocked: true });
  const ready = rec.open();
  await new Promise(resolve => setImmediate(resolve));
  startupTimeout();
  await assert.rejects(ready, /启动超时/);
  assert.equal(track.readyState, 'ended');
  assert.equal(context().state, 'closed');
});

for (const reason of ['mute', 'ended', 'stall', 'suspended']) {
  test('采集中断时不提交残缺语音 ' + reason, async () => {
    const { rec, callbacks, feed, result, timers, track, wait, context } = setup();
    await rec.open();
    rec.start(callbacks);
    feed(600, 0.1);
    if (reason === 'mute') { track.muted = true; track.onmute(); }
    if (reason === 'ended') track.onended();
    if (reason === 'stall') wait(5000);
    if (reason === 'suspended') { context().state = 'suspended'; context().onstatechange(); }
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0].message, /中断/);
    assert.equal(result.clips.length, 0);
    assert.equal(track.readyState, 'ended');
    assert.equal(timers.size, 0);
  });
}
