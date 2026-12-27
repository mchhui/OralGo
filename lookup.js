(() => {
  'use strict';

  // Exact word forms only. Do not reuse an override for a different inflection.
  const corrections = new Map(Object.entries({
    backpropagation: 'ˌbækˌpɹɑpəˈɡeɪʃən',
    voxel: 'ˈvɑksəl', voxels: 'ˈvɑksəlz',
    perceptron: 'pɚˈsɛptɹɑn', perceptrons: 'pɚˈsɛptɹɑnz',
    convolution: 'ˌkɑnvəˈluʃən', convolutional: 'ˌkɑnvəˈluʃənəl',
    hyperparameter: 'ˌhaɪpɚpəˈɹæmətɚ', hyperparameters: 'ˌhaɪpɚpəˈɹæmətɚz',
    encoders: 'ɛnˈkoʊdɚz', decoders: 'diˈkoʊdɚz',
    classifiers: 'ˈklæsəˌfaɪɚz', finetuning: 'ˌfaɪnˈtunɪŋ'
  }));
  const labels = {
    correction: '专业词修正', dictionary: 'Ingglish · 词典', custom: 'Ingglish · 内置修正',
    stemming: '词形推导', compound: '复合词拆分', g2p: '拼读规则',
    initialism: '缩写拼读', british: '英美拼写转换'
  };
  const bundle = './assets/ipa/ingglish-0.1.1.js';
  let worker, script, sequence = 0;

  // Local file URLs cannot create workers in Chromium. Load the same script on demand.
  function loadScript() {
    if (!script) script = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = bundle;
      el.onload = resolve;
      el.onerror = () => { script = null; el.remove(); reject(new Error()); };
      document.head.append(el);
    });
    return script;
  }

  async function pronounce(text, signal) {
    const ipa = corrections.get(text.toLowerCase());
    if (ipa) return {ipa, source:'correction'};
    if (location.protocol === 'file:' || !window.Worker) {
      await loadScript();
      return window.Ingglish.pronounce(text);
    }
    // The reader only shows one popup. A new press cancels the old listener.
    if (!worker) worker = new Worker(bundle);
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const engine = worker;
      function cleanup() {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        engine.removeEventListener('message', receive);
        engine.removeEventListener('error', fail);
      }
      function cancel() { cleanup(); resolve(null); }
      function fail() {
        cleanup();
        engine.terminate();
        worker = null;
        reject(new Error());
      }
      function receive({data}) {
        if (data.id !== id) return;
        if (data.error) return fail();
        cleanup();
        resolve(data.answer);
      }
      const timer = setTimeout(fail, 20000);
      signal.addEventListener('abort', cancel, {once:true});
      engine.addEventListener('message', receive);
      engine.addEventListener('error', fail);
      engine.postMessage({id, word:text});
    });
  }

  window.createWordLookup = (list, {onHold}) => {
    const $ = id => document.getElementById(id);
    const popup = $('pronunciation'), result = $('lookupResult'), credit = $('lookupCredit');
    let press, anchor, request, suppressTap = false;

    function cancelPress() {
      clearTimeout(press?.timer);
      press = null;
    }

    function close() {
      cancelPress();
      if (!anchor) return false;
      request?.abort();
      request = null;
      anchor.classList.remove('looking-up');
      anchor = null;
      popup.hidden = true;
      return true;
    }

    function position() {
      if (!anchor?.isConnected) return close();
      const r = anchor.getBoundingClientRect();
      const {offsetHeight:h,offsetWidth:w} = popup;
      const left = r.left + (r.width - w)/2;
      const top = r.top >= h + 24 ? r.top - h - 12 : r.bottom + 12;
      popup.style.left = Math.max(12, Math.min(innerWidth - w - 12, left)) + 'px';
      popup.style.top = Math.max(12, Math.min(innerHeight - h - 12, top)) + 'px';
    }

    function show(message, answer) {
      result.textContent = message;
      credit.hidden = !answer;
      credit.textContent = '';
      if (answer) {
        const row = document.createElement('div');
        row.lang = 'en';
        row.textContent = '/' + answer.ipa + '/';
        result.append(row);
        const predicted = !['dictionary','correction','custom'].includes(answer.source);
        credit.classList.toggle('predicted', predicted);
        credit.textContent = (predicted ? '推测读音 · ' : '') + (labels[answer.source] || '规则推导');
      }
      position();
    }

    async function open(word) {
      anchor = word;
      word.classList.add('looking-up');
      const text = word.textContent.replaceAll('’', "'");
      $('lookupWord').textContent = word.textContent;
      popup.hidden = false;
      popup.scrollTop = 0;
      if (!/^[a-z]+(?:'[a-z]+)*$/i.test(text) || text.length > 128) return show('无法查询该词');
      const controller = request = new AbortController();
      show('正在查音标…');
      try {
        const answer = await pronounce(text, controller.signal);
        if (request !== controller) return;
        show(answer ? '' : '未查到读音', answer);
      } catch {
        if (request === controller) show('本机词典加载失败，请联网刷新后重试。');
      } finally {
        if (request === controller) request = null;
      }
    }

    $('closeLookup').onclick = close;
    document.addEventListener('pointerdown', e => {
      suppressTap = false;
      cancelPress();
      if (popup.contains(e.target)) return;
      close();
      if (!e.isPrimary || e.button !== 0 || !list.contains(e.target)) return;
      const word = e.target.closest('.word');
      if (!word) return;
      press = {id:e.pointerId, x:e.clientX, y:e.clientY, timer:setTimeout(() => {
        press = null;
        if (!word.isConnected) return;
        suppressTap = true;
        onHold();
        open(word);
      }, 480)};
    }, true);
    document.addEventListener('pointermove', e => {
      if (press?.id === e.pointerId && Math.hypot(e.clientX-press.x, e.clientY-press.y) > 10) cancelPress();
    }, {passive:true});
    document.addEventListener('pointerup', cancelPress);
    document.addEventListener('pointercancel', cancelPress);
    // A completed hold may still produce a click, including on a different row.
    list.addEventListener('click', e => {
      if (suppressTap && e.detail) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
    list.addEventListener('contextmenu', e => {
      if (e.target.closest('.word')) e.preventDefault();
    });
    list.addEventListener('scroll', close, {passive:true});
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    document.addEventListener('visibilitychange', close);
    return close;
  };
})();
