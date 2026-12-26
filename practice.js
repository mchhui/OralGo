// Each attempt captures its book and global line number. Moving the reader
// invalidates pending playback/recording callbacks, not an already sent score.
(() => {
  'use strict';

  function evaluate(raw, threshold) {
    const {SuggestedScore: total, PronCompletion: fraction, PronAccuracy: accuracy} = raw;
    if (![total, fraction, accuracy].every(Number.isFinite) || total < 0 || total > 100 ||
        accuracy < 0 || accuracy > 100 || fraction <= 0 || fraction > 1) {
      throw new Error('未能匹配这句话，请检查麦克风后再读一次。');
    }
    const words = (Array.isArray(raw.Words) ? raw.Words : []).map(w => ({
      word: String(w.Word || w.ReferenceWord || '').replace(/_\d+$/, ''),
      mark: w.MatchTag,
      score: Math.round(w.PronAccuracy)
    }));
    const score = +total.toFixed(1);
    const completion = +(fraction * 100).toFixed(1);
    const passed = score >= threshold && completion >= 90;
    return {
      score, passed, lastPassed: passed, threshold,
      accuracy: Math.round(accuracy),
      completion,
      fluency: Number.isFinite(raw.PronFluency) && raw.PronFluency >= 0
        ? Math.round(raw.PronFluency * 100) : null,
      words, recordedAt: Date.now()
    };
  }

  function wavURL(samples) {
    const header = new DataView(new ArrayBuffer(44));
    function label(offset, str) {
      for (let i=0; i<str.length; i++) header.setUint8(offset+i, str.charCodeAt(i));
    }
    label(0,'RIFF'); label(8,'WAVEfmt '); label(36,'data');
    for (const [offset, value] of [[4,36+samples.byteLength],[16,16],[24,16000],[28,32000],[40,samples.byteLength]])
      header.setUint32(offset,value,true);
    for (const [offset, value] of [[20,1],[22,1],[32,2],[34,16]])
      header.setUint16(offset,value,true);
    return URL.createObjectURL(new Blob([header, samples], {type:'audio/wav'}));
  }

  window.createPractice = ({current, notify, save, advance, onLevel}) => {
    const recordings = new Map();
    const pending = new Map();
    let active = false, state = 'idle', recorder, version = 0, timer;
    let stopAudio, failureCount = 0, lock;
    const valid = v => version === v;

    function show(next, message) {
      state = next;
      notify({state, message, active});
    }

    function interrupt() {
      ++version;
      clearTimeout(timer);
      recorder?.cancel();
      stopAudio?.();
      stopAudio = null;
      return version;
    }

    async function keepAwake() {
      if (!active || !current()?.options.awake || !navigator.wakeLock || lock) return;
      try {
        const sentinel = await navigator.wakeLock.request('screen');
        if (!active || lock) { await sentinel.release(); return; }
        lock = sentinel;
        sentinel.addEventListener('release', () => { if (lock === sentinel) lock = null; });
      } catch { /* Power saving may deny the request. Recording still works. */ }
    }

    function pause(message = '') {
      active = false;
      interrupt();
      recorder?.close();
      recorder = null;
      lock?.release().catch(() => {});
      lock = null;
      show('idle',message);
    }

    function leave() {
      pause();
      for (const controller of pending.values()) controller.abort();
      pending.clear();
      recordings.clear();
      failureCount = 0;
    }

    function audioDemo(text, ended) {
      if (!window.speechSynthesis) return ended(false);
      const voice = new SpeechSynthesisUtterance(text);
      voice.lang = 'en-US';
      voice.rate = 0.92;
      const voices = speechSynthesis.getVoices();
      const english = voices.find(v => v.lang === 'en-US' && v.localService)
        || voices.find(v => /^en[-_]/i.test(v.lang) && v.localService);
      if (english) voice.voice = english;
      voice.onend = () => ended(true);
      voice.onerror = () => ended(false);
      stopAudio = () => {
        voice.onend = voice.onerror = null;
        speechSynthesis.cancel();
      };
      speechSynthesis.speak(voice);
    }

    function audioReplay(samples, ended) {
      const url = wavURL(samples);
      const sound = new Audio(url);
      stopAudio = () => {
        sound.onended = sound.onerror = null;
        sound.pause();
        URL.revokeObjectURL(url);
      };
      sound.onended = () => ended(true);
      sound.onerror = () => ended(false);
      sound.play().catch(() => ended(false));
    }

    function play(replay = false, force = false) {
      const {text,index} = current();
      const kind = replay ? 'replay' : 'demo';
      const stopping = !force && state === kind;
      const v = interrupt();
      if (stopping) {
        if (active) listen(v); else show('idle');
        return;
      }
      show(kind, replay ? '正在回放录音' : '正在播放示范');
      let finished = false;
      function ended(ok) {
        if (!valid(v) || finished) return;
        finished = true;
        clearTimeout(timer);
        stopAudio?.();
        stopAudio = null;
        if (!ok) return pause(replay ? '无法播放录音' : '无法播放示范，请检查设备的英语语音包。');
        if (active) {
          show('ready','准备朗读');
          timer = setTimeout(() => listen(v), 350);
        } else show('idle');
      }
      // 长段落的示范朗读可能超过一分钟，回放仍受单次录音时长限制。
      timer = setTimeout(() => ended(false), replay ? 60000 : 120000);
      try {
        if (!replay) audioDemo(text,ended);
        else if (recordings.has(index)) audioReplay(recordings.get(index),ended);
        else ended(false);
      } catch { ended(false); }
    }

    async function send(v, attempt, pcm) {
      const {id,index,text,options,credentials} = attempt;
      recordings.delete(index);
      recordings.set(index,pcm);
      if (recordings.size > 12) recordings.delete(recordings.keys().next().value);
      const controller = new AbortController();
      pending.set(index, controller);
      show('grading','正在评测…');
      try {
        const raw = await window.soe.assess({...credentials,text,pcm,signal:controller.signal});
        if (controller.signal.aborted) return;
        const result = evaluate(raw, options.threshold);
        await save(id,index,result);
        if (!valid(v)) return;
        if (result.passed) {
          failureCount = 0;
          if (!options.next) return pause('本次通过');
          show('passed','通过');
          timer = setTimeout(() => {
            if (valid(v) && !advance()) pause('已读到课本末尾');
          },1200);
        } else {
          ++failureCount;
          show('retry',result.completion < 90 ? '再完整读一遍' : '请再读一次');
          timer = setTimeout(() => {
            if (!valid(v)) return;
            if (failureCount % 2 === 0) play();
            else listen(v);
          },1800);
        }
      } catch (err) {
        if (valid(v)) pause(err.name === 'AbortError' ? '' : err.message);
      } finally {
        if (pending.get(index) === controller) pending.delete(index);
      }
    }

    function listen(v) {
      if (!valid(v) || !active) return;
      const attempt = current();
      if (pending.has(attempt.index)) return pause('这句还在评分，请稍后再读。');
      show('waiting','等待开口');
      try {
        recorder.start({
          silenceMs: attempt.options.silence,
          onLevel: level => { if (valid(v)) onLevel(level); },
          onSpeech: () => { if (valid(v)) show('recording','正在聆听'); },
          onFinish: pcm => { if (valid(v)) send(v,attempt,pcm); },
          onError: err => { if (valid(v)) pause(err.message); }
        });
      } catch (error) { pause(error.message); }
    }

    async function begin() {
      const {error} = window.soe.plan(current().text);
      if (error) return pause(error);
      const v = interrupt();
      active = true;
      show('opening','正在开启麦克风…');
      keepAwake();
      try {
        if (!recorder) recorder = window.createRecorder();
        await recorder.open();
        if (!valid(v)) return;
        if (current().options.demo) play();
        else listen(v);
      } catch (error) {
        if (valid(v)) pause(error.message || '无法启动麦克风。');
      }
    }

    function move() {
      failureCount = 0;
      if (!active || state === 'opening') return pause();
      const {error} = window.soe.plan(current().text);
      if (error) return pause(error);
      const v = interrupt();
      if (current().options.demo) play(false,true);
      else listen(v);
    }

    return {begin, pause, leave, move, play,
      canReplay: index => recordings.has(index),
      get active(){ return active; },
      get state(){ return state; }
    };
  };
})();
