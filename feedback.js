// Normalize Tencent's latest assessment for storage. Recreate the display model
// from that data on demand so older word-only results stay readable.
(() => {
  'use strict';

  const valid = (v, max) => Number.isFinite(v) && v >= 0 && v <= max;
  const points = v => valid(v, 100) ? Math.round(v) : null;
  const percent = v => valid(v, 1) ? Math.round(v*100) : null;
  const clean = v => typeof v === 'string' ? v.trim() : '';
  const norm = str => str.toLowerCase().replaceAll('’', "'");
  const tag = n => Number.isInteger(n) && n >= 0 && n <= 4 ? n : 0;
  const wordOf = s => clean(s).replace(/_\d+$/, '');
  const wordLimit = 75;
  const phoneLimit = 75;

  function normalize(w, mode) {
    const mark = tag(w.MatchTag);
    const reference = wordOf(w.ReferenceWord).replace(/^\*$/, '');
    // A numeral may expand into several spoken words with one shared reference.
    const word = wordOf(w.Word).replace(/^\*$/, '') || reference;
    const matched = mark === 0 || mark === 3;
    const row = {word:word || (mark === 1 ? '额外语音' : '未识别'), mark,
      score:matched ? points(w.PronAccuracy) : null, fluency:matched ? percent(w.PronFluency) : null};
    if (reference && norm(word) !== norm(reference)) row.reference = reference;
    if (valid(w.MemBeginTime,60000) && valid(w.MemEndTime,60000) && w.MemEndTime > w.MemBeginTime) {
      row.start = w.MemBeginTime;
      row.end = w.MemEndTime;
    }
    if (matched && mode === 1 && Array.isArray(w.PhoneInfos) && w.PhoneInfos.length) {
      row.phones = w.PhoneInfos.filter(Boolean).map(p => ({
        phone:clean(p.Phone), letters:clean(p.ReferenceLetter),
        mark:tag(p.MatchTag), score:points(p.PronAccuracy)
      })).filter(p => p.phone && !/^(sil|sp|pau)$/i.test(p.phone));
    }
    return row;
  }

  function evaluate(raw, threshold, mode) {
    const {SuggestedScore: total, PronCompletion: fraction, PronAccuracy: accuracy} = raw;
    if (!valid(total,100) || !valid(accuracy,100) || !valid(fraction,1) || fraction <= 0) {
      throw new Error('未能匹配这句话，请检查麦克风后再读一次。');
    }
    const score = +total.toFixed(1);
    const completion = +(fraction*100).toFixed(1);
    const passed = score >= threshold && completion >= 90;
    return {
      mode, score, passed, lastPassed:passed, threshold, completion,
      accuracy:points(accuracy), fluency:percent(raw.PronFluency),
      words:Array.isArray(raw.Words) ? raw.Words.filter(Boolean).map(w => normalize(w,mode)) : [],
      recordedAt:Date.now()
    };
  }

  // Never guess the letter span from the IPA spelling. Check the mapping
  // against the complete token, or accept a single unambiguous letter group.
  function span(word, phones, i) {
    const mapped = phones.map(p => norm(p.letters || ''));
    const part = mapped[i], key = norm(word);
    if (!part) return null;
    let offset = key.indexOf(part);
    if (mapped.join('') === key) offset = mapped.slice(0,i).join('').length;
    else if (offset < 0 || key.lastIndexOf(part) !== offset) return null;
    return [offset,offset+part.length];
  }

  function diagnose(row, prev, next, text) {
    const {word, score, mark, fluency, phones} = row;
    const issues = [];
    function add(rank, kind, label, title, tip, extra) {
      issues.push({rank, kind, label, title, tip, ...extra});
    }
    if (mark === 2) {
      const before = prev && !prev.mark, after = next && !next.mark;
      const where = before && after ? '在 '+prev.word+' 和 '+next.word+' 之间' :
        before ? '在 '+prev.word+' 后' : after ? '在 '+next.word+' 前' : '';
      add(0,'missing','可能漏读','可能漏读 · '+word,where+'补上 '+word+'，再读整句。');
    } else if (mark === 1) {
      if (word === '额外语音' || word === '*') {
        const where = prev && !prev.mark ? prev.word+' 后' : next && !next.mark ? next.word+' 前' : '句中';
        add(5,'extra','可能多读','可能多读','回听整句，检查'+where+'是否有额外的词或重复。');
      } else add(5,'extra','可能多读','可能多读 · '+word,'回听整句，检查是否多读或重复了 '+word+'。');
    } else if (mark === 4) {
      add(600,'unknown','词典未收录',word+' · 词典未收录','本次评测没有这个词的可靠读音，先核对术语或缩写。');
    } else {
      for (const [i,p] of phones.entries()) {
        if (p.mark === 4 || (!p.mark && (p.score == null || p.score >= phoneLimit))) continue;
        const sound = p.ipa ? '/'+p.ipa+'/' : '第 '+(i+1)+' 个音';
        const label = ['偏弱','可能多读','可能漏读','不匹配'][p.mark||0];
        const tip = !p.mark && window.oralPhones.tip(p.ipa);
        add(20+(p.score ?? 0),'phone',sound+' '+label,word+' · '+sound+' '+label,
          tip || ('放慢 '+word+'，留意'+sound+'，再读整句。'),{i, range:span(word,phones,i)});
      }
      if (mark === 3 && !issues.length)
        add(10,'mismatch','读音不匹配',word+' · 读音不匹配','对照原文慢读 '+word+'，再放回句中。');
      if (mark === 0 && score != null && score < wordLimit && !issues.length) {
        add(20+score,'word','准确度偏低',word+' · 准确度偏低',
          next ? '先慢读 “'+word+' '+next.word+'”，再按正常语速读整句。' : '先单独慢读 '+word+'，再放回句中。');
      }
      if (!mark && next && !next.mark && row.end != null && next.start != null &&
          row.pos != null && next.pos != null && /^\s+$/.test(text.slice(row.pos+word.length,next.pos))) {
        const gap = next.start-row.end;
        if (gap >= 700 && gap <= 60000) {
          const label = '停顿 '+(gap/1000).toFixed(1)+' 秒';
          add(300-gap/1000,'pause',label,label,'回听整句，听听 '+word+' 和 '+next.word+' 之间的停顿是否自然。');
        }
      }
      if (!mark && fluency != null && fluency < 70 && !issues.some(x => x.kind==='pause')) {
        const phrase = next ? word+' '+next.word : prev ? prev.word+' '+word : word;
        add(400+fluency,'flow','流利度偏低',word+' · 流利度偏低','试着把 “'+phrase+'” 连贯地读出来，再读整句。');
      }
    }
    return issues.sort((a,b) => a.rank-b.rank);
  }
  // Match whole tokens in order. Inserted words must not consume a word in
  // the lesson. A missing or normalized token must not break the rest of a line.
  function analyze(s, text) {
    const tokens = [...text.matchAll(/[a-z]+(?:['’][a-z]+)*/gi)];
    let cursor = 0;
    const rows = (s.words || []).map((w, index) => {
      const row = {...w, word:w.mark === 1 && w.word === '*' ? '额外语音' : w.word,
        index, mark:tag(w.mark), score:points(w.score),
        phones:(w.phones || []).map(p => ({...p, ipa:window.oralPhones.ipa(p.phone)}))};
      if (row.mark !== 1 && !row.reference) {
        const target = norm(row.word);
        const i = tokens.findIndex((t,n) => n >= cursor && norm(t[0]) === target);
        if (i !== -1) {
          row.pos = tokens[i].index;
          row.word = tokens[i][0];
          cursor = i+1;
        }
      }
      return row;
    });
    rows.forEach((r,i) => {
      r.issues = diagnose(r,rows[i-1],rows[i+1],text);
      r.issue = r.issues[0];
    });
    const issues = rows.filter(r => r.issue).sort((a,b) => a.issue.rank-b.issue.rank);
    const main = issues[0];
    const passed = s.lastPassed ?? s.passed;
    let title = passed ? '本次通过' : '再读一次';
    let tip = passed ? '保持这个节奏，继续下一句。' :
      s.completion < 90 ? '从头到尾读完整句，留意句末的词。' :
      s.fluency != null && s.fluency < 70 ? '按意群停顿，试着把每组词连起来读。' : '放慢语速，把每个词读清楚。';
    if (main) {
      title = main.issue.title;
      tip = main.issue.tip;
      if (s.repeat && !passed) tip = '两次都在这里失分。'+tip;
      else if (passed) tip = '已通过。'+tip;
    } else if (passed && s.improved) {
      title = '通过 · '+s.improved;
      tip = '这次有进步，继续保持。';
    }
    return {rows, issues, main, title, tip};
  }

  // Save only a short comparison, never the previous full assessment.
  function compare(result, old, text) {
    if (!old || old.lastPassed !== false) return;
    const before = analyze(old,text).main;
    if (!before || before.pos == null) return;
    const after = analyze(result,text);
    const same = after.rows.find(r => r.pos === before.pos);
    if (!same) return;
    const {kind,i} = before.issue;
    if (same === after.main && kind === same.issue.kind && i === same.issue.i &&
        !['pause','unknown'].includes(kind)) {
      result.repeat = true;
    }
    if (!result.passed || same.issue) return;
    if (kind === 'missing' && result.completion > old.completion) result.improved = '补上了 '+same.word;
    if (kind === 'phone') {
      const a = before.phones[i], b = same.phones[i];
      if (b?.ipa && a.ipa === b.ipa && a.score != null && b.score > a.score)
        result.improved = '/'+b.ipa+'/ 更清楚了';
    }
  }

  window.oralFeedback = Object.freeze({evaluate, analyze, compare});
})();
