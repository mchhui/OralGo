(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const value = n => Number.isFinite(n) && n >= 0 ? n : '—';
  const seconds = ms => (ms/1000).toFixed(2);

  function add(parent, tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }

  function showWord(row, only, primary) {
    const {word, mark, score, fluency, phones, issue} = row;
    const item = document.createElement('details');
    const summary = add(item,'summary');
    if (!only) add(summary,'small',String(row.index+1).padStart(2,'0'));
    add(summary,'strong',word).lang = 'en';
    if (issue) add(summary,'span',issue.label,'issue-label');
    const scored = mark !== 2 && mark !== 4 && Number.isFinite(score);
    add(summary,'b',scored ? score+' 分' : '—');
    const info = ['准确度 '+(scored ? score : '—'), '流利度 '+value(fluency)];
    if (row.reference) info.unshift('原文 '+row.reference);
    if (row.start != null) info.push(seconds(row.start)+'–'+seconds(row.end)+' 秒');
    add(item,'p',info.join('　'),'word-metrics');
    if (phones.length) {
      const grid = add(item,'div',null,'phones');
      grid.setAttribute('aria-label','音素准确度');
      for (const p of phones) {
        const weak = p.mark || (p.score != null && p.score < 75);
        const tile = add(grid,'span',null,weak?'problem':'');
        if (p.letters) add(tile,'small',p.letters);
        add(tile,'b',p.ipa || p.phone);
        add(tile,'small',value(p.score));
      }
      if (phones.some(p => !p.ipa)) add(item,'p','未能唯一转换的音素保留智聆原符号。','footnote');
    }
    for (const issue of row.issues) {
      const line = add(item,'p',null,'suggestion');
      if (issue.kind === 'phone' || row.issues.length>1) add(line,'b',issue.label+'　');
      line.append(issue.tip);
    }
    item.open = primary;
    return item;
  }

  function verdict(s) {
    const threshold = s.threshold ?? 75;
    if (s.lastPassed ?? s.passed) return '本次通过。'+(s.improved ? s.improved+'。' : '得分和完整度均已达标。');
    const reasons = [];
    if (s.score < threshold) reasons.push('总分还差 '+Number((threshold-s.score).toFixed(1))+' 分');
    if (s.completion < 90) reasons.push('完整度未达到 90%');
    return '本次未通过。'+(reasons.length ? reasons.join('，')+'。' : '');
  }

  window.openReport = ({modal, highlight, score:s, text, index, practice, retry}) => {
    const {rows,issues,main} = window.oralFeedback.analyze(s,text);
    modal('第 '+(index+1)+' 句 · 详细报告',`
      <div id="reportBody">
        <div class="metrics" id="metrics"></div>
        <p id="verdict"></p>
        <p id="quote" class="quote" lang="en"></p>
        <div class="filters" role="group" aria-label="报告筛选">
          <button id="issues" aria-controls="feedback"></button>
          <button id="everything" aria-controls="feedback"></button>
        </div>
        <div id="feedback"></div>
        <div id="reportNotes"></div>
      </div>
      <div class="report-actions">
        <button class="outline" id="reportReplay">回听整句</button>
        <button class="primary" id="retry">再读一次</button>
      </div>`);
    for (const [name,n] of [['本次得分',s.score],['准确度',s.accuracy],
        ['完整度',Number.isFinite(s.completion) ? s.completion+'%' : '—'],['流利度',value(s.fluency)]]) {
      add(add($('metrics'),'span',name),'b',n ?? '—');
    }
    $('verdict').textContent = verdict(s);
    $('verdict').classList.toggle('ok',s.lastPassed ?? s.passed);
    highlight($('quote'),text,s,main);
    $('issues').textContent = '需要关注 '+issues.length;
    $('everything').textContent = '全部单词 '+rows.length;
    function render(only) {
      const scroll = $('reportBody'), filters = $('issues').parentElement;
      const pastHeader = filters.getBoundingClientRect().top <= scroll.getBoundingClientRect().top;
      $('issues').setAttribute('aria-pressed',String(only));
      $('everything').setAttribute('aria-pressed',String(!only));
      const selected = only ? issues : rows;
      const list = $('feedback');
      list.replaceChildren(...selected.map(r => showWord(r,only,r === main)));
      if (!selected.length) add(list,'p',rows.length ? '没有需要特别提醒的单词。' : '本次没有逐词数据。');
      if (pastHeader) scroll.scrollTop += list.getBoundingClientRect().top - filters.getBoundingClientRect().bottom;
    }
    $('issues').onclick = () => render(true);
    $('everything').onclick = () => render(false);
    render(issues.length>0);
    const note = msg => add($('reportNotes'),'p',msg,'footnote');
    if (s.mode === 2) note('段落评测只显示词级结果。停顿时长由词间间隔估算，不单独扣分。');
    else if (!s.mode) note('这是旧版评分，仅显示已保存的数据。');
    else if (!rows.some(r => r.phones.length)) note('本次未返回音素明细。');
    else note('音素得分用于定位练习重点，不能据此判断实际读成了哪个音。');
    note('共练习 '+(s.attempts ?? 1)+' 次，最高 '+(s.bestScore ?? s.score)+' 分。本次通过要求为 '+
      (s.threshold ?? 75)+' 分，完整度至少 90%。');
    const replay = $('reportReplay');
    replay.disabled = !practice.canReplay(index,s.recordedAt);
    if (replay.disabled) note('这次录音已不在内存中。只临时保留本次打开课本后的最近 12 句录音。');
    replay.onclick = () => practice.play(true);
    $('retry').onclick = () => { $('sheet').close(); retry(); };
  };
})();
