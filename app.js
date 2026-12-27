(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const pageSize = 20;
  const sample = JSON.parse($('sample').textContent);
  const sheet = $('sheet'), panel = $('panel'), list = $('lines');
  const defaults = {demo:false, next:true, awake:true, threshold:75, silence:1800};
  const modeHelp = '每条英文按词数自动切换评测模式。1–30 词用句子模式，31–120 词用段落模式。超过 120 词请先拆分。';
  let options = {...defaults};
  try { Object.assign(options,JSON.parse(localStorage.getItem('practice-options'))); } catch {}
  let book = null, index = 0, toastTimer, shelfVersion = 0;
  const accounts = {tencent:null, deepseek:null};
  const saved = new Set();
  const failed = new Set();
  const tencentFields = ['appid','secretId','secretKey','token'];
  const validTencent = v => /^\d+$/.test(v.appid) && v.secretId && v.secretKey;
  const validKey = k => typeof k === 'string' && /^\S+$/.test(k);

  async function restoreAccount(name) {
    try {
      const value = await oralData.readSecret(name);
      if (value === null) return;
      const valid = name === 'tencent' ?
        tencentFields.every(k => typeof value[k] === 'string') && validTencent(value) : validKey(value);
      if (!valid) throw new Error();
      accounts[name] = value;
      saved.add(name);
    } catch { failed.add(name); }
  }

  function accountStatus(name) {
    if (saved.has(name)) return '本机已保存';
    if (accounts[name]) return '仅本页';
    return failed.has(name) ? '无法读取本机存储' : '未配置';
  }

  function toast(text) {
    clearTimeout(toastTimer);
    $('toast').textContent = text;
    $('toast').hidden = false;
    toastTimer = setTimeout(() => { $('toast').hidden = true; },3500);
  }

  // HTML templates contain only application strings; book text is always textContent.
  function modal(title, html) {
    closeLookup();
    if (book) practice.pause();
    $('sheetTitle').textContent = title;
    panel.innerHTML = html;
    if (!sheet.open) sheet.showModal();
    panel.scrollTop = 0;
  }
  $('dismiss').onclick = () => sheet.close();
  sheet.onclose = () => { if (!sheet.open) panel.replaceChildren(); };
  sheet.onclick = e => {
    const rect = sheet.getBoundingClientRect();
    if (e.target === sheet && (e.clientX < rect.left || e.clientX > rect.right ||
        e.clientY < rect.top || e.clientY > rect.bottom)) sheet.close();
  };

  function download({bookname, lines}) {
    const blob = new Blob([JSON.stringify({bookname,lines},null,2)], {type:'application/json'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = bookname.replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-').slice(0,90)+'.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href),1000);
  }

  function openImport() {
    modal('导入课本',`
      <button class="drop" id="choose">${icon('upload')}<strong>选择 JSON 文件</strong><span>也可拖动文件到这里</span></button>
      <input id="file" type="file" accept=".json,application/json" hidden>
      <div id="importError" class="error" role="alert"></div>
      <p>${modeHelp}</p>
      <pre>{
  "bookname": "Morning",
  "lines": [
    "The sky is turning pink.",
    "I walk down to the river."
  ]
}</pre>
      <button class="link" id="download">下载示例课本</button>`);
    const choose = $('choose'), input = $('file'), message = $('importError');
    choose.onclick = () => input.click();
    input.onchange = () => load(input.files[0]);
    choose.ondragover = e => { e.preventDefault(); choose.classList.add('over'); };
    choose.ondragleave = () => choose.classList.remove('over');
    choose.ondrop = e => { e.preventDefault(); choose.classList.remove('over'); load(e.dataTransfer.files[0]); };
    $('download').onclick = () => download(sample);
    async function load(file) {
      if (!file || choose.disabled) return;
      choose.disabled = true;
      try {
        const data = JSON.parse((await file.text()).replace(/^\uFEFF/,''));
        if (!choose.isConnected) return;
        const added = await library.add(data);
        if (choose.isConnected) sheet.close();
        if (!book) await renderShelf();
        toast(`已导入 ${added.lines.length} 句`);
      } catch(error) {
        message.textContent = error instanceof SyntaxError ? '无法解析 JSON，请检查文件格式。' : error.message;
      } finally {
        input.value = '';
        choose.disabled = false;
      }
    }
  }
  $('import').onclick = openImport;

  function manage(item) {
    modal(item.bookname,`<p>共 ${item.lines.length} 句，已读 ${item.read.length} 句，通过 ${passedCount(item)} 句。</p>
      <div class="menu">
        <button id="export">导出课本 JSON</button>
        <button id="reset">重置练习进度</button>
        <button id="remove" class="danger">从书架移除</button>
      </div>`);
    $('export').onclick = () => download(item);
    $('remove').onclick = () => confirm(true);
    $('reset').onclick = () => confirm(false);
    function confirm(remove) {
      modal(remove?'移除课本？':'重置进度？',`
        <p id="name"></p>
        <p>${remove?'将删除这本课本和它的所有练习记录。':'将清空本书评分和阅读位置，保留课本内容。'}此操作无法撤销。</p>
        <div class="row"><button class="outline" id="cancel">取消</button>
        <button class="primary destructive" id="yes">${remove?'确认移除':'确认重置'}</button></div>`);
      $('name').textContent = item.bookname;
      $('cancel').onclick = () => sheet.close();
      $('yes').onclick = async () => {
        $('yes').disabled = true;
        try {
          if (remove) await library.remove(item.id);
          else await library.update(item.id,{reset:true});
          await renderShelf();
        } catch(error) { toast(error.message); }
        sheet.close();
      };
    }
  }

  const passedCount = item => Object.values(item.scores).filter(s => s.passed).length;

  function card(item) {
    const el = document.createElement('article');
    const count = item.lines.length, read = item.read.length;
    const percent = Math.floor(read*100/count);
    const continued = read || item.cursor;
    el.className = 'book';
    const label = continued ? '上次停在第 '+(item.cursor+1)+' 句' : item.sample ? '示例课本' : '我的课本';
    el.innerHTML = `<div class="caption">${icon('book')} ${label}<i></i>共 ${count} 句</div>
      <h2></h2>
      <div class="book-progress">
        <div><span>已读 ${read} / ${count} 句</span><span>${percent}%</span></div>
        <div class="meter"><div style="width:${percent}%"></div></div>
      </div>
      <button class="primary start">${icon('play')}${continued?'继续练习':'开始练习'}</button>
      <button class="icon more" aria-label="管理课本" title="管理课本">${icon('more')}</button>`;
    el.querySelector('h2').textContent = item.bookname;
    el.querySelector('.more').onclick = e => { e.stopPropagation(); manage(item); };
    el.onclick = () => enter(item);
    return el;
  }

  async function renderShelf() {
    const version = ++shelfVersion;
    const items = await library.list();
    if (version !== shelfVersion || book) return;
    $('books').replaceChildren(...items.map(card));
    $('books').removeAttribute('aria-busy');
    $('count').textContent = items.length+' 本';
    if (!items.length) {
      $('books').innerHTML = `<div class="empty">${icon('book')}<h2>书架还是空的</h2>
        <p>导入 JSON 课本，或从示例开始。</p>
        <button class="primary" id="restore">添加示例课本</button></div>`;
      $('restore').onclick = async () => {
        try { await library.add(sample); await renderShelf(); } catch(e) { toast(e.message); }
      };
    }
  }

  $('help').onclick = () => modal('练习指南',`
    <h3>导入课本</h3><p>选择一本课本，或导入含 bookname 和 lines 的 JSON 文件。点课本右上角可导出、重置或移除。</p>
    <h3>选句与翻页</h3><p>上下滚动看课文，轻点选句，点底部「示范」听朗读。左右滑动翻页，也可以点页码跳转。电脑可用左右键翻页、上下键选句。</p>
    <h3>查音标</h3><p>长按英文单词先查本机缓存。配置 DeepSeek 密钥后，未缓存的单词会自动联网查询，按你的账号计费。只发送选中的单词，AI 音标仅供参考。点空白处关闭。</p>
    <h3>连续朗读</h3><p>在设置中填写腾讯云凭证。点麦克风开始，停顿后自动评分。切换句子会丢弃未说完的录音，离开页面会暂停练习。</p>
    <h3>评测模式</h3><p>${modeHelp} 单次录音到 58 秒会自动提交。</p>
    <h3>已读和通过</h3><p>收到有效评分才记已读。得分达到设置值且完整度至少 90% 即通过。绿点表示通过，橙点表示待加强。点分数查看详情。</p>
    <p>课本和进度只存于本浏览器。清除网站数据会丢失进度。导出课本不含个人记录。</p>`);

  function settings(start = false, lookup = false) {
    const privacy = '只在个人设备保存。同一域名下的其他网页也可能使用密钥。取消勾选并应用可删除本机副本。';
    modal(start ? '连接腾讯云智聆' : '练习设置',`
      <form id="preferences" autocomplete="off">
        <details id="tencentSettings" ${start || (!lookup && !accounts.tencent) ? 'open':''}>
          <summary>腾讯云智聆 <small id="tencentState">${accountStatus('tencent')}</small></summary>
          <p>使用口语评测（新版）。推荐填写<a href="https://cloud.tencent.com/document/product/1774/107352" target="_blank" rel="noopener noreferrer">临时凭证</a>，或仅有评测权限的子账号。请勿使用主账号密钥。</p>
          <label>AppID<input id="appid" autocomplete="off" inputmode="numeric" placeholder="腾讯云数字 AppID"></label>
          <label>SecretId<input id="secretId" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
          <label>SecretKey<input id="secretKey" type="password" autocomplete="new-password"></label>
          <label>Token<input id="token" type="password" placeholder="使用临时凭证时填写" autocomplete="new-password"></label>
          <label class="remember"><input type="checkbox" id="rememberTencent">在此浏览器保存腾讯云凭证</label>
          <small class="privacy">${privacy}</small>
          <button type="button" class="link danger" id="forget">清除腾讯云凭证</button>
          <p>评测时将当前条目和录音直传腾讯云，按你的账号计费。31–120 词自动使用段落模式，每 20 词计一次，不足 20 词按一次计。</p>
        </details>
        <details id="deepseekSettings" ${start?'hidden':''} ${lookup?'open':''}>
          <summary>DeepSeek 音标 <small id="deepseekState">${accountStatus('deepseek')}</small></summary>
          <p>长按未缓存的词会自动请求 DeepSeek，只发送该词，按你的账号计费。查过的词可离线查看。<a href="https://platform.deepseek.com/api_keys" target="_blank" rel="noreferrer">获取密钥</a></p>
          <label>API Key<input type="password" id="deepseekKey" autocomplete="new-password" autocapitalize="none" spellcheck="false" placeholder="DeepSeek API Key"></label>
          <label class="remember"><input type="checkbox" id="rememberDeepSeek">在此浏览器保存 DeepSeek 密钥</label>
          <small class="privacy">${privacy}</small>
          <button type="button" class="link danger" id="forgetDS">清除 DeepSeek 密钥</button>
          <div class="cache-row"><span id="ipaCount">音标缓存</span><button class="link" id="clearIPA" type="button">清空音标缓存</button></div>
        </details>
        <div class="preferences" ${start?'hidden':''}>
          <label>每句开始前播放示范<input type="checkbox" id="autoDemo"></label>
          <label>通过后自动下一句<input type="checkbox" id="autoNext"></label>
          <label>练习时保持亮屏<input type="checkbox" id="awake"></label>
          <label>通过分数<input id="threshold" type="number" min="1" max="100" required></label>
          <label>静音后提交<select id="silence"><option value="1200">1.2 秒</option><option value="1800">1.8 秒</option><option value="2500">2.5 秒</option><option value="3500">3.5 秒</option></select></label>
        </div>
        <div class="apply-settings">
          <div class="error" role="alert" id="configError"></div>
          <button class="primary full">${start?'应用并开始朗读':'应用设置'}</button>
        </div>
      </form>`);
    const form = $('preferences'), error = $('configError');
    const remember = {tencent:$('rememberTencent'), deepseek:$('rememberDeepSeek')};
    const forget = {tencent:$('forget'), deepseek:$('forgetDS')};
    for (const key of tencentFields) $(key).value = accounts.tencent?.[key] || '';
    $('deepseekKey').value = accounts.deepseek || '';
    $('autoDemo').checked = options.demo;
    $('autoNext').checked = options.next;
    $('awake').checked = options.awake;
    $('threshold').value = options.threshold;
    $('silence').value = options.silence;
    const count = $('ipaCount'), clear = $('clearIPA');
    if (!start) oralData.countIPA().then(n => {
      count.textContent = '已缓存 ' + n + ' 个词';
      clear.disabled = !n;
    }).catch(() => { count.textContent = '本机缓存不可用'; clear.disabled = true; });
    clear.onclick = async () => {
      if (!confirm('清空本机所有已查音标？下次联网查询会重新计费。')) return;
      try {
        await oralData.clearIPA();
        count.textContent = '已缓存 0 个词';
        clear.disabled = true;
      } catch { error.textContent = '缓存清除失败，请检查浏览器存储权限。'; }
    };
    for (const name of Object.keys(accounts)) {
      remember[name].checked = saved.has(name);
      forget[name].hidden = !accounts[name] && !failed.has(name);
      forget[name].onclick = async () => {
        form.inert = true;
        try {
          if (saved.has(name) || failed.has(name)) await oralData.changeSecrets({[name]:null});
          accounts[name] = null;
          saved.delete(name);
          failed.delete(name);
          if (name === 'tencent' && book) practice.leave();
          if (!form.isConnected) return;
          for (const key of name === 'tencent' ? tencentFields : ['deepseekKey']) $(key).value = '';
          $(name+'State').textContent = '未配置';
          remember[name].checked = false;
          forget[name].hidden = true;
          error.textContent = '';
        } catch { error.textContent = '清除失败，请检查浏览器存储权限。'; }
        finally { form.inert = false; }
      };
    }
    form.onsubmit = async e => {
      e.preventDefault();
      const values = Object.fromEntries(tencentFields.map(k => [k,$(k).value.trim()]));
      const needed = start || remember.tencent.checked || Object.values(values).some(Boolean);
      if (needed && !validTencent(values)) {
        $('tencentSettings').open = true;
        error.textContent = '请填写数字 AppID、SecretId 和 SecretKey。';
        return;
      }
      const ds = $('deepseekKey').value.trim();
      if (!start && (ds || remember.deepseek.checked) && !validKey(ds)) {
        $('deepseekSettings').open = true;
        error.textContent = '请填写有效的 DeepSeek API Key。';
        return;
      }
      const next = {tencent: needed ? values : null};
      if (!start) next.deepseek = ds || null;
      const changes = {};
      for (const [name, value] of Object.entries(next)) {
        if (remember[name].checked) {
          if (!saved.has(name) || JSON.stringify(value) !== JSON.stringify(accounts[name])) changes[name] = value;
        } else if (saved.has(name)) changes[name] = null;
      }
      const preferences = { demo:$('autoDemo').checked, next:$('autoNext').checked, awake:$('awake').checked,
        threshold:Number($('threshold').value), silence:Number($('silence').value) };
      form.inert = true;
      try {
        await oralData.changeSecrets(changes);
      } catch {
        error.textContent = '无法更新本机凭证。请检查浏览器存储权限，或取消勾选后仅在本页使用。';
        return;
      } finally { form.inert = false; }
      for (const [name, value] of Object.entries(changes)) {
        if (value) saved.add(name); else saved.delete(name);
        failed.delete(name);
      }
      Object.assign(accounts, next);
      if (!form.isConnected || !sheet.open) return;
      options = preferences;
      try { localStorage.setItem('practice-options',JSON.stringify(options)); } catch {}
      sheet.close();
      if (start) practice.begin();
      else toast('已应用设置');
    };
  }
  $('settings').onclick = () => settings();

  function highlight(target,text,result) {
    // Keep the word targets in place when only another sentence's score changes.
    if (target.hasChildNodes() && target.renderedScore === result) return;
    target.renderedScore = result;
    const words = result ? result.words.filter(w => w.mark !== 1) : [];
    const fragment = document.createDocumentFragment();
    let wi = 0;
    for (const token of text.split(/([a-zA-Z]+(?:['’][a-zA-Z]+)*)/g)) {
      if (!/^[a-z]/i.test(token)) { fragment.append(token); continue; }
      const word = words[wi];
      const match = word && token.toLowerCase().replaceAll('’',"'") === word.word.toLowerCase();
      if (match) wi++;
      const issue = match && word.mark !== 4 && (word.mark === 2 || word.mark === 3 || word.score < 75);
      const el = document.createElement(issue ? 'em' : 'span');
      el.className = 'word';
      if (issue) el.classList.add(word.mark || word.score < 60 ? 'poor' : 'weak');
      el.textContent = token;
      fragment.append(el);
    }
    if (target.querySelector('.looking-up')) closeLookup();
    target.replaceChildren(fragment);
  }

  function scoreDetails() {
    const s = book.scores[index];
    if (!s) return;
    modal('第 '+(index+1)+' 句 · '+(s.lastPassed?'本次通过':'再练一次'),`
      <p class="quote" lang="en" id="quote"></p>
      <div class="metrics">
        <span>本次得分<b>${s.score}</b></span>
        <span>准确度<b>${s.accuracy}</b></span>
        <span>完整度<b>${s.completion}%</b></span>
        <span>流利度<b>${s.fluency??'—'}</b></span>
      </div>
      <p>共练习 ${s.attempts} 次，最高 ${s.bestScore} 分。通过要求为 ${s.threshold} 分，完整度至少 90%。</p>
      <div class="word-feedback" id="feedback"></div>
      <button class="primary full" id="retry">再读一次</button>`);
    highlight($('quote'),book.lines[index],s);
    const issues = s.words.filter(w => w.mark || w.score < 75);
    for (const w of issues) {
      const line = document.createElement('p');
      const reason = ['发音可以更清晰，听示范后再试', '可能多读', '可能漏读', '请对照示范重读', '词典未收录'][w.mark];
      line.textContent = w.word+'  ·  '+(reason || '建议重读')+(!w.mark ? `（${w.score} 分）` : '');
      $('feedback').append(line);
    }
    $('retry').onclick = () => { sheet.close(); startListening(); };
  }
  $('score').onclick = scoreDetails;

  const pageOf = i => Math.floor(i / pageSize);
  const pages = () => Math.ceil(book.lines.length/pageSize);
  function pageMenu() {
    const resume = practice.active;
    modal('选择页面',`<p>已读 ${book.read.length} / ${book.lines.length} 句　通过 ${passedCount(book)} 句</p>
      <div class="grid" id="grid"></div>`);
    const read = new Set(book.read);
    for (let i=0; i<pages(); i++) {
      const start = i*pageSize, end = Math.min(start+pageSize,book.lines.length);
      let amount = 0;
      for (let j=start; j<end; j++) if (read.has(j)) amount++;
      const tile = document.createElement('button');
      tile.className = i === pageOf(index) ? 'here' : amount === end-start ? 'all' : '';
      tile.innerHTML = `第 ${i+1} 页<small>${amount} / ${end-start} 已读</small>`;
      tile.onclick = () => {
        sheet.close();
        if (i !== pageOf(index)) select(start);
        else center();
        if (resume && !document.hidden) startListening();
      };
      $('grid').append(tile);
    }
    $('grid').querySelector('.here').scrollIntoView({block:'nearest'});
  }
  $('pages').onclick = pageMenu;

  function showProgress() {
    $('readCount').textContent = `已读 ${book.read.length} / ${book.lines.length} 句`;
    $('bookMeter').firstElementChild.style.width = 100*book.read.length/book.lines.length+'%';
    $('pageText').textContent = `第 ${pageOf(index)+1} / ${pages()} 页`;
    const s = book.scores[index];
    $('score').hidden = !s;
    if (s) {
      $('score').textContent = s.score+' 分 ›';
      $('score').className = s.lastPassed ? 'pass' : 'retry';
    }
    for (const row of list.children) {
      const i = Number(row.dataset.index);
      const selected = i === index;
      const result = book.scores[i];
      row.classList.toggle('selected', selected);
      row.setAttribute('aria-current', String(selected));
      row.querySelector('.num').className = 'num '+(result ? (result.passed ? 'done':'again') : '');
      row.setAttribute('aria-label',`第 ${i+1} 句，${result?(result.passed?'已通过':'待加强'):'未读'}，${book.lines[i]}`);
      highlight(row.lastElementChild,book.lines[i],selected ? result : undefined);
    }
  }

  function center(smooth=true) {
    const row = list.querySelector('.selected');
    if (!row) return;
    // 课文上下各有 10% 的渐隐区。长句先缩小字号，仍放不下时从开头显示。
    list.classList.remove('compact');
    if (row.offsetHeight > list.clientHeight*0.8) list.classList.add('compact');
    const behavior = smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant';
    const top = row.offsetTop - Math.max(list.clientHeight*0.1,(list.clientHeight-row.offsetHeight)*0.43);
    list.scrollTo({top,behavior});
  }

  function renderPage() {
    closeLookup();
    const start = pageOf(index)*pageSize;
    list.replaceChildren();
    for (let i=start; i<Math.min(start+pageSize,book.lines.length); i++) {
      const line = document.createElement('button');
      line.className = 'line';
      line.dataset.index = i;
      line.innerHTML = `<span class="num">${String(i+1).padStart(2,'0')}</span><span lang="en"></span>`;
      line.onclick = () => select(i);
      list.append(line);
    }
    showProgress();
    center(false);
  }

  function select(i) {
    if (!book || i<0 || i>=book.lines.length || index === i) return;
    closeLookup();
    const changed = pageOf(i) !== pageOf(index);
    index = i;
    book.cursor = i;
    library.update(book.id,{cursor:i}).catch(error => toast(error.message));
    if (changed) renderPage();
    else { showProgress(); center(); }
    practice.move();
  }

  function turn(dir) {
    const page = pageOf(index)+dir;
    if (page<0 || page>=pages()) return toast(dir<0?'已经是第一页':'已经是最后一页');
    select(page*pageSize);
  }

  let touch, blockClickUntil = 0;
  const closeLookup = window.createWordLookup(list, {
    onHold: () => { touch = null; },
    getKey: () => accounts.deepseek,
    configure: () => settings(false,true)
  });
  list.addEventListener('touchstart',e => {
    const finger = e.touches[0];
    touch = e.touches.length === 1 ? [finger.clientX,finger.clientY] : null;
  },{passive:true});
  list.addEventListener('touchcancel',() => { touch = null; });
  list.addEventListener('touchend',e => {
    if (!touch) return;
    const [x,y] = touch;
    touch = null;
    const dx = e.changedTouches[0].clientX-x, dy = e.changedTouches[0].clientY-y;
    if (Math.abs(dx)>54 && Math.abs(dx)>1.5*Math.abs(dy)) {
      blockClickUntil = performance.now()+350;
      turn(dx<0 ? 1 : -1);
    }
  },{passive:true});
  list.addEventListener('click', e => {
    if (performance.now()<blockClickUntil) e.stopPropagation();
  },true);

  function startListening() {
    center();
    const {error} = window.soe.plan(book.lines[index]);
    if (error) return practice.pause(error);
    if (!accounts.tencent) return settings(true);
    practice.begin();
  }
  function demo() {
    if ($('demo').disabled) return;
    center();
    practice.play();
  }
  function toggle() { if (practice.active) practice.pause('已暂停'); else startListening(); }
  $('record').onclick = toggle;
  $('demo').onclick = demo;
  $('replay').onclick = () => practice.play(true);

  const practice = window.createPractice({
    current: () => book && ({id:book.id,index,text:book.lines[index],options,credentials:accounts.tencent}),
    advance() {
      if (!book || index+1>=book.lines.length) return false;
      select(index+1);
      return true;
    },
    notify({state,message,active}) {
      if (!book) return;
      $('record').classList.toggle('listening',active);
      $('record').querySelector('use').setAttribute('href',active?'#i-pause':'#i-mic');
      $('record').querySelector('b').textContent = active?'暂停':'开始朗读';
      const {mode, words, error} = window.soe.plan(book.lines[index]);
      const label = mode === 2 ? '段落模式' : '句子模式';
      if (!message) message = error || `${label} · ${words} 词`;
      else if (state === 'waiting' || state === 'recording' || state === 'grading')
        message = label+' · '+message;
      $('status').textContent = message;
      $('wave').hidden = state !== 'recording' && state !== 'waiting';
      $('replay').disabled = !practice.canReplay(index);
      $('replay').classList.toggle('playing',state==='replay');
      $('demo').classList.toggle('playing',state==='demo');
      const busy = state==='opening' || state==='grading';
      $('demo').disabled = busy;
      if (busy) $('replay').disabled = true;
    },
    onLevel(level) {
      if (!$('wave').hidden) $('wave').style.setProperty('--level',Math.min(1,level*2));
    },
    async save(id,i,result) {
      const updated = await library.update(id,{ mark:{index:i,read:true,result} });
      if (book?.id !== id) return;
      book.read = updated.read;
      book.scores = updated.scores;
      showProgress();
    }
  });

  function view(reader) {
    closeLookup();
    $('reader').hidden = $('back').hidden = $('readerTitle').hidden = !reader;
    $('brand').hidden = $('shelf').hidden = $('help').hidden = reader;
    document.body.classList.toggle('reading', reader);
    document.title = reader ? book.bookname+' · 开口英语' : '开口英语 · 我的书架';
    window.scrollTo(0,0);
  }
  function enter(item, push=true) {
    book = item;
    index = item.cursor;
    if (push) history.pushState({reader:item.id},'', '#practice');
    $('readerTitle').textContent = item.bookname;
    view(true);
    renderPage();
    practice.pause();
    if (library.temporary) toast('当前浏览器无法保存进度');
  }
  async function shelf() {
    practice.leave();
    book = null;
    view(false);
    await renderShelf();
  }
  $('back').onclick = () => {
    if (history.state?.reader) history.back();
    else shelf();
  };

  async function route() {
    if (sheet.open) sheet.close();
    const id = history.state?.reader;
    const item = id && location.hash==='#practice' && await library.get(id);
    if (item) enter(item,false);
    else await shelf();
  }

  window.addEventListener('keydown', e => {
    if (!book || sheet.open || e.ctrlKey || e.altKey || e.metaKey) return;
    switch (e.key) {
      case 'ArrowLeft': turn(-1); break;
      case 'ArrowRight': turn(1); break;
      case 'ArrowUp': select(index-1); break;
      case 'ArrowDown': select(index+1); break;
      case 'Escape': if (!closeLookup()) practice.pause(); break;
      default: return;
    }
    e.preventDefault();
  });
  document.addEventListener('visibilitychange',() => {
    if (document.hidden && book) practice.pause('已暂停');
    if (!document.hidden && !book) renderShelf().catch(e => toast(e.message));
  });
  window.addEventListener('pagehide',() => practice.leave());
  window.addEventListener('resize',() => { if (book && !sheet.open) center(false); });

  async function init() {
    $('settings').disabled = true;
    await Promise.all([library.init(sample), restoreAccount('tencent'), restoreAccount('deepseek')]);
    $('settings').disabled = false;
    if (library.temporary) {
      $('storageHint').textContent = '本地存储不可用，关闭页面后记录将丢失';
      $('storageHint').className = 'danger';
    }
    await route();
    window.addEventListener('popstate',route);
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('./sw.js').catch(() => toast('离线缓存不可用，可继续在线练习。'));
    }
  }
  init().catch(error => { $('books').textContent = error.message; });
})();
