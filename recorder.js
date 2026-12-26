// 整句在本地录完后才交给调用方。取消或采集异常时丢弃本句。
(() => {
  'use strict';

  const RATE = 16000;
  const FRAME_MS = 20;
  const SAMPLES = RATE * FRAME_MS / 1000;
  const NO_VOICE = '没有听到清晰的朗读，请靠近麦克风再试。';
  const INTERRUPTED = '麦克风已中断，请检查设备和录音权限后重新开始。';

  // 按输入采样率进行加权降采样。跨回调保留余数，兼容 44.1 kHz 等非整数倍输入。
  function pcmFrames(rate, emit) {
    let left = rate, sum = 0, used = 0, frame = new Int16Array(SAMPLES);
    return input => {
      for (const value of input) {
        let weight = RATE;
        while (weight > 0) {
          const part = Math.min(weight, left);
          sum += value * part;
          weight -= part;
          left -= part;
          if (left > 0) continue;
          frame[used++] = Math.max(-32768, Math.min(32767, Math.round(sum * 32768 / rate)));
          left = rate;
          sum = 0;
          if (used === SAMPLES) {
            if (!emit(frame)) return;
            used = 0;
            frame = new Int16Array(SAMPLES);
          }
        }
      }
    };
  }

  function detector(rate, options, complete) {
    const frames = [];
    const silence = Math.ceil((options.silenceMs || 1800) / FRAME_MS);
    const attack = 5; // 约 100 ms 连续声音，过滤短促的敲击。
    let started = false, loud = 0, quiet = 0, elapsed = 0;
    let floor = 0.002;
    function finish() {
      if (!started) return complete(new Error(NO_VOICE));
      // 保留结尾 200 ms，避免整段等待时间计入流利度。
      const count = frames.length - Math.max(0, quiet - 200 / FRAME_MS);
      const pcm = new Int16Array(count * SAMPLES);
      for (let i = 0; i < count; i++) pcm.set(frames[i], i * SAMPLES);
      complete(null, pcm);
    }
    const push = pcmFrames(rate, frame => {
      let sum = 0, energy = 0;
      for (const x of frame) {
        sum += x;
        energy += x * x;
      }
      const rms = Math.sqrt(Math.max(0, energy / SAMPLES - (sum / SAMPLES) ** 2)) / 32768;
      const gate = Math.max(0.006, floor * 2.8);
      elapsed += FRAME_MS;
      frames.push(frame);
      if (elapsed % 60 === 0) options.onLevel?.(Math.min(1, Math.sqrt(rms * 7)));
      if (!started) {
        if (frames.length > 300 / FRAME_MS + attack) frames.shift();
        if (rms >= gate) loud++;
        else {
          loud = Math.max(0, loud - 2);
          floor = Math.min(0.012, floor * 0.94 + rms * 0.06);
        }
        if (loud >= attack) {
          started = true;
          options.onSpeech?.();
        } else if (elapsed >= 30000) {
          complete(new Error(NO_VOICE));
          return false;
        }
      } else {
        quiet = rms >= gate * 0.66 ? 0 : quiet + 1;
        if (quiet >= silence || frames.length * FRAME_MS >= 58000) {
          finish();
          return false;
        }
      }
      return true;
    });
    return { push, finish };
  }

  // 在音频线程合并多个渲染块，减少主线程消息量；输出端始终为静音。
  const moduleSource = `
    class Reader extends AudioWorkletProcessor {
      constructor() {
        super();
        this.port.onmessage = () => { this.stopped = true; };
        this.samples = new Float32Array(1024);
        this.length = 0;
      }
      process([channels]) {
        if (this.stopped) return false;
        const input = channels[0];
        if (input) {
          for (const value of input) {
            this.samples[this.length++] = value;
            if (this.length === this.samples.length) {
              this.port.postMessage(this.samples, [this.samples.buffer]);
              this.samples = new Float32Array(1024);
              this.length = 0;
            }
          }
        }
        return true;
      }
    }
    registerProcessor('english-reader', Reader);
  `;

  async function installWorklet(ctx) {
    if (!ctx.audioWorklet || !window.AudioWorkletNode) return false;
    let url;
    try {
      url = URL.createObjectURL(new Blob([moduleSource], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(url);
      return true;
    } catch {
      return false; // 部分浏览器或页面策略禁止加载 Blob 模块。
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  const stopTracks = stream => stream?.getTracks().forEach(track => track.stop());
  const errors = {
    NotAllowedError: '请在浏览器和系统设置中允许使用麦克风，然后重新开始。',
    SecurityError: '浏览器禁止使用麦克风，请检查站点权限。',
    NotFoundError: '未发现麦克风，请连接录音设备后再试。',
    NotReadableError: '无法使用麦克风，请关闭占用麦克风的应用后再试。'
  };

  window.createRecorder = function createRecorder() {
    let session = null, active = null;

    function cancel() {
      if (!active) return;
      const { timer, node } = active;
      active = null;
      clearInterval(timer);
      session.track.enabled = false;
      session.source.disconnect();
      if (node?.port) {
        node.port.onmessage = node.onprocessorerror = null;
        node.port.postMessage('stop');
        node.port.close();
      } else if (node) node.onaudioprocess = null;
      node?.disconnect();
    }

    function close() {
      if (!session) return;
      cancel();
      const s = session;
      session = null;
      s.abort?.(new DOMException('已取消麦克风请求。', 'AbortError'));
      if (s.track) s.track.onended = s.track.onmute = null;
      stopTracks(s.stream);
      if (s.ctx) {
        s.ctx.onstatechange = null;
        s.ctx.close().catch(() => {});
      }
    }

    function interrupt() {
      const error = new Error(INTERRUPTED);
      const report = active?.options.onError;
      close();
      report?.(error);
    }

    async function prepare(s) {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('当前页面无法录音，请用新版浏览器通过 HTTPS 或 localhost 打开。');
      }
      const ctx = s.ctx = new Context();
      const audio = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
      async function capture() {
        const stream = await navigator.mediaDevices.getUserMedia({ audio });
        if (session !== s) return stopTracks(stream);
        s.stream = stream;
        s.track = stream.getAudioTracks()[0];
        if (!s.track || s.track.readyState === 'ended') throw new Error(INTERRUPTED);
        s.track.enabled = false;
        s.track.onended = () => {
          if (session !== s) return;
          if (s.abort) s.abort(new Error(INTERRUPTED));
          else interrupt();
        };
        s.track.onmute = () => { if (session === s && active && s.track.muted) interrupt(); };
        // 允许用户慢慢选择授权。拿到录音轨后，防止系统挂起导致启动一直卡住。
        s.watch = setTimeout(() => s.abort?.(new Error('录音启动超时，请重新开始。')), 8000);
      }
      const [worklet] = await Promise.all([installWorklet(ctx), ctx.resume(), capture()]);
      if (session !== s) return;
      s.worklet = worklet;
      s.source = ctx.createMediaStreamSource(s.stream);
      ctx.onstatechange = () => {
        if (session === s && active && ctx.state !== 'running') interrupt();
      };
    }

    function open() {
      if (session) return session.ready;
      const s = session = {};
      const aborted = new Promise((_, reject) => { s.abort = reject; });
      s.ready = Promise.race([prepare(s), aborted])
        .catch(err => {
          if (session !== s) throw err;
          close();
          throw new Error(errors[err.name] || (err.name === 'Error' ? err.message : '麦克风启动失败，请检查设备后重试。'));
        })
        .finally(() => {
          clearTimeout(s.watch);
          s.abort = null;
        });
      return s.ready;
    }

    function start(options = {}) {
      cancel();
      if (!session?.source || session.ctx.state !== 'running' || session.track.readyState === 'ended') {
        close();
        return options.onError?.(new Error(INTERRUPTED));
      }
      const { ctx, source, track } = session;
      const run = active = { options, last: Date.now() };
      const vad = detector(ctx.sampleRate, options, (error, pcm) => {
        if (active !== run) return;
        cancel();
        if (error) options.onError?.(error);
        else options.onFinish?.(pcm);
      });
      run.finish = vad.finish;
      const input = samples => {
        if (active !== run) return;
        run.last = Date.now();
        vad.push(samples);
      };
      try {
        if (session.worklet) {
          const node = run.node = new AudioWorkletNode(ctx, 'english-reader', {
            channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1]
          });
          node.port.onmessage = event => input(event.data);
          node.onprocessorerror = () => { if (active === run) interrupt(); };
        } else {
          const node = run.node = ctx.createScriptProcessor(1024, 1, 1);
          node.onaudioprocess = event => input(event.inputBuffer.getChannelData(0));
        }
        source.connect(run.node);
        run.node.connect(ctx.destination);
        track.enabled = true;
        run.timer = setInterval(() => {
          if (active === run && (track.muted || Date.now() - run.last > 4000)) interrupt();
        }, 1000);
      } catch {
        interrupt();
      }
    }

    return { open, start, cancel, close, finish: () => active?.finish() };
  };
})();
