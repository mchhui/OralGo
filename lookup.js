(() => {
  'use strict';

  const instruction = 'You are an American English pronunciation dictionary. The input is one word. ' +
    'Return only a JSON object like {"ipa":["/ɹiːd/","/ɹɛd/"]}. Give 1 to 4 common General American ' +
    'phonemic IPA pronunciations of the EXACT written form, including inflection endings, syllable stress, ' +
    'and distinct readings of homographs. Use one slash-delimited transcription per item. ' +
    'For technical terms use established pronunciations. If uncertain return {"ipa":[]}. No definitions.';

  function validate(ipa) {
    if (!Array.isArray(ipa) || ipa.length > 4) return [];
    const valid = ipa.filter(p => typeof p === 'string' && p.length <= 256 &&
      /^\/[a-z\u0250-\u02afˈˌːˑæðθŋ. ()\u0300-\u036f]+\/$/u.test(p) &&
      /[a-z\u0250-\u02afæðθŋ]/u.test(p));
    return [...new Set(valid)];
  }

  async function queryIPA(word, apiKey, signal) {
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method:'POST', signal, credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer', redirect:'error',
      headers:{'Content-Type':'application/json', Authorization:'Bearer ' + apiKey},
      body:JSON.stringify({
        model:'deepseek-flash', thinking:{type:'disabled'}, response_format:{type:'json_object'},
        max_tokens:256, temperature:0, stream:false,
        messages:[{role:'system',content:instruction},{role:'user',content:word}]
      })
    });
    if (!response.ok) {
      const message = {
        401:'DeepSeek 密钥无效，请检查设置。', 403:'DeepSeek 拒绝了请求，请检查账号权限。',
        402:'DeepSeek 账户余额不足。', 429:'查询过于频繁，请稍后再试。'
      }[response.status] || 'DeepSeek 暂时无法查询，请稍后重试。';
      return {message, configure:response.status === 401 || response.status === 403};
    }
    const answer = await response.json();
    const choice = answer.choices?.[0];
    if (choice?.finish_reason && choice.finish_reason !== 'stop') return {message:'未获得完整音标，请重试。'};
    const items = validate(JSON.parse(choice?.message?.content)?.ipa);
    return items.length ? {items} : {message:'未查到可靠的音标。'};
  }

  window.createWordLookup = (list, {onHold, getKey, configure}) => {
    const $ = id => document.getElementById(id);
    const popup = $('pronunciation'), result = $('lookupResult');
    const settings = $('configureLookup'), credit = $('lookupCredit');
    let press, anchor, request, suppressTap = false;
    settings.onclick = configure;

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

    function show(message, items = [], source = '', needsKey = false) {
      result.textContent = message;
      for (const ipa of items) {
        const row = document.createElement('div');
        const tag = document.createElement('small');
        tag.textContent = '美音';
        row.append(tag, ipa);
        result.append(row);
      }
      settings.hidden = !needsKey;
      credit.hidden = !source;
      credit.textContent = source;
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
      // Keep acronyms and mixed case distinct (US vs us), and never stem the word.
      const key = /^[A-Z][a-z']+$/.test(text) ? text.toLowerCase() : text;
      const controller = request = new AbortController();
      let timer;
      show('正在查音标…');
      try {
        const cached = validate(await oralData.getIPA(key).catch(() => null));
        if (request !== controller) return;
        if (cached.length) return show('', cached, 'DeepSeek · 本机缓存');
        const apiKey = getKey();
        if (!apiKey) return show('本机还没有这个词，配置密钥后可联网查询。', [], '', true);
        if (navigator.onLine === false) return show('本机还没有这个词，请联网后重试。');
        show('正在用 DeepSeek 查音标…');
        timer = setTimeout(() => controller.abort(), 15000);
        const answer = await queryIPA(text, apiKey, controller.signal);
        clearTimeout(timer);
        if (request !== controller) return;
        if (!answer.items) return show(answer.message, [], '', answer.configure);
        const stored = await oralData.putIPA(key, answer.items).then(() => true, () => false);
        if (request === controller) {
          show('', answer.items, stored ? 'DeepSeek · 已缓存' : 'DeepSeek · 本机缓存失败');
        }
      } catch (error) {
        if (request !== controller) return;
        if (controller.signal.aborted) show('查询超时，请稍后重试。');
        else if (error instanceof SyntaxError) show('返回的音标格式无效，请重试。');
        else show('连接 DeepSeek 失败，请检查网络后重试。');
      } finally {
        clearTimeout(timer);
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
