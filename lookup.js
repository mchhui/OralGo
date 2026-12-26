(() => {
  'use strict';

  // Load a classic script on demand so the same word list works under file://.
  let dictionary;
  function loadDictionary() {
    if (!dictionary) {
      dictionary = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'assets/ipa/en-us.js';
        const timer = setTimeout(finish, 8000);
        function finish() {
          clearTimeout(timer);
          script.remove();
          if (window.oralGoIPAData) resolve(window.oralGoIPAData);
          else reject(new Error('词表加载失败'));
        }
        script.onload = script.onerror = finish;
        document.head.append(script);
      }).catch(error => { dictionary = null; throw error; });
    }
    return dictionary;
  }

  async function localIPA(key) {
    const data = await loadDictionary();
    // Match a complete TSV key without allocating 125,000 objects on a phone.
    const field = key + '\t';
    const offset = data.indexOf('\n' + field);
    if (offset < 0 && !data.startsWith(field)) return [];
    const start = offset + 1 + field.length;
    const end = data.indexOf('\n', start);
    return data.slice(start, end < 0 ? undefined : end)
      .split(', ').map(text => ({text, label:'美音'}));
  }

  function onlineIPA(data) {
    const pronunciations = new Map();
    for (const entry of data.entries || []) {
      for (const item of entry.pronunciations || []) {
        if (item.type !== 'ipa' || typeof item.text !== 'string' || !item.text.trim()) continue;
        const tags = item.tags || [];
        const label = tags.includes('US') || tags.includes('General American') ? '美音'
          : tags.includes('UK') || tags.includes('Received Pronunciation') ? '英音' : 'IPA';
        pronunciations.set(item.text, {text:item.text, label});
      }
    }
    return [...pronunciations.values()].sort((a,b) => (b.label === '美音') - (a.label === '美音'));
  }

  window.createWordLookup = (list, onHold) => {
    const $ = id => document.getElementById(id);
    const popup = $('pronunciation'), result = $('lookupResult'), action = $('lookupAction');
    const online = $('onlineLookup'), credit = $('lookupCredit');
    let press, anchor, request, suppressTap = false;
    const keyOf = word => word.textContent.toLowerCase().replaceAll('’', "'");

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

    function show(items, message, retry = false) {
      result.textContent = items.length ? '' : message;
      for (const {text, label} of items) {
        const row = document.createElement('div');
        const tag = document.createElement('small');
        tag.textContent = label;
        row.append(tag, text);
        result.append(row);
      }
      action.hidden = !retry;
      position();
    }

    async function open(word) {
      anchor = word;
      word.classList.add('looking-up');
      $('lookupWord').textContent = word.textContent;
      credit.hidden = true;
      popup.hidden = false;
      popup.scrollTop = 0;
      show([], '正在查音标…');
      try {
        const items = await localIPA(keyOf(word));
        if (anchor === word) show(items, '离线词典未收录', !items.length);
      } catch {
        if (anchor === word) show([], '离线词典暂不可用', true);
      }
    }

    online.onclick = async () => {
      if (!anchor || request) return;
      const key = keyOf(anchor);
      if (!/^[a-z]+(?:'[a-z]+)*$/.test(key) || key.length > 128) return show([], '无法查询该词');
      const controller = request = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      show([], '正在联网查音标…');
      try {
        const response = await fetch('https://freedictionaryapi.com/api/v1/entries/en/' + encodeURIComponent(key) + '?translations=false', {
          signal:controller.signal, credentials:'omit', referrerPolicy:'no-referrer', redirect:'error'
        });
        if (request !== controller) return;
        if (response.status === 404) return show([], '在线词典也未收录');
        if (response.status === 429) return show([], '查询次数已达上限，请稍后再试');
        if (!response.ok) throw new Error('词典服务暂不可用');
        const data = await response.json();
        if (request !== controller) return;
        const items = onlineIPA(data);
        if (items.length) {
          const source = data.source?.url;
          $('wordSource').href = typeof source === 'string' && source.startsWith('https://en.wiktionary.org/wiki/')
            ? source : 'https://en.wiktionary.org/wiki/' + encodeURIComponent(key);
          credit.hidden = false;
        }
        show(items, '在线词典也没有音标');
      } catch {
        if (request === controller) show([], '联网查询失败，请稍后再试', true);
      } finally {
        clearTimeout(timeout);
        if (request === controller) request = null;
      }
    };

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
