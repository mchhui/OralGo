// English Phone codes: https://cloud.tencent.com/document/product/1774/107371
(() => {
  'use strict';

  // A bare ah, er or ao is ambiguous in SOE. Leave the original code in
  // the report if we lack an explicit IPA value or a distinguishing stress.
  const codes = new Map(Object.entries({
    ih:'ɪ', uh:'ʊ', eh:'e', ae:'æ', iy:'i', uw:'u', aa:'ɑ',
    ah0:'ə', ah1:'ʌ', ah2:'ʌ', er0:'ɚ', er1:'ɝ', er2:'ɝ',
    ey:'eɪ', ay:'aɪ', oy:'ɔɪ', aw:'aʊ', ow:'oʊ',
    'ih,r':'ɪə', 'eh,r':'ɛə', 'uh,r':'ʊə',
    th:'θ', dh:'ð', sh:'ʃ', zh:'ʒ', ch:'tʃ', jh:'dʒ', hh:'h', ng:'ŋ', y:'j'
  }));

  const tips = new Map(Object.entries({
    θ:'舌尖轻放在上下齿间，向外送气。',
    ð:'舌尖轻放在上下齿间，送气时让声带振动。',
    f:'上齿轻触下唇，从缝隙持续送气。',
    v:'上齿轻触下唇，送气时让声带振动。',
    s:'舌尖靠近上齿后方，让气流从舌中间穿过。',
    z:'舌尖靠近上齿后方，送气时让声带振动。',
    ʃ:'双唇稍向前，舌面抬向上齿龈后方，持续送气。',
    ʒ:'双唇稍向前，舌面抬向上齿龈后方，带声送气。',
    tʃ:'舌面先抵住上齿龈后方，松开时发出摩擦声。',
    dʒ:'舌面先抵住上齿龈后方，松开时带声摩擦。',
    h:'放松喉部，像给玻璃哈气一样轻轻呼气。',
    p:'先闭紧双唇，再短促放开，避免添上元音。',
    b:'双唇合拢，带声放开，避免添上元音。',
    t:'舌尖先轻抵上齿龈，再短促放开。',
    d:'舌尖轻抵上齿龈，再带声放开。',
    k:'舌后部先顶住软腭，再短促放开。',
    g:'舌后部先顶住软腭，再带声放开。',
    m:'双唇闭合，带声让气流从鼻腔通过。',
    n:'舌尖抵住上齿龈，让气流从鼻腔通过。',
    ŋ:'舌后部抬起抵住软腭，让气流从鼻腔通过。',
    l:'舌尖轻碰上齿龈，让气流从舌头两侧通过。',
    r:'舌尖稍向后收，避免碰到上腭，双唇略收圆。',
    j:'舌面前部靠近硬腭，迅速滑向后面的元音。',
    w:'先把嘴唇收圆，再迅速滑向后面的元音。',
    i:'舌面前部抬高，嘴角微展，保持音色稳定。',
    ɪ:'舌面前部稍抬，嘴角和下巴放松，发音短而轻。',
    e:'嘴角略向两侧展开，舌面前部稍抬。',
    æ:'嘴角稍向两侧展开，下巴放低，舌头靠前。',
    ə:'口腔放松，舌头居中，轻轻带过。',
    ʌ:'双唇放松，下巴略放低，舌头自然居中。',
    ɜ:'双唇放松，舌面中部稍抬，保持口形稳定。',
    ɚ:'舌头略向后收，轻声带过，舌尖不碰上腭。',
    ɝ:'舌头稍向后收，舌尖不碰上腭，发音饱满。',
    ɑ:'下巴放低，舌头向后放平，双唇自然张开。',
    ɒ:'嘴唇略收圆，下巴放低，舌头靠后。',
    ɔ:'双唇收圆，舌面后部抬起，保持口形稳定。',
    ʊ:'嘴唇稍收圆，舌后部轻抬，保持放松。',
    u:'嘴唇收圆，舌后部抬高，保持气流平稳。',
    eɪ:'从半开的口形起音，舌面向前上方滑动。',
    aɪ:'先张开嘴，再向前上方抬舌，口形逐渐收小。',
    ɔɪ:'从圆唇起音，逐渐展开嘴角并抬高舌面前部。',
    aʊ:'先张开嘴，发音过程中逐渐把双唇收圆。',
    oʊ:'双唇从略圆逐渐收紧，连贯地滑向尾音。',
    ɪə:'舌面前部稍抬起音，再放松滑向中央。',
    ɛə:'嘴角微展，舌面向口腔中央自然滑动。',
    ʊə:'双唇稍收圆起音，再放松滑向中央。'
  }));
  const aliases = new Map(Object.entries({ɹ:'r', ɡ:'g', ɛ:'e', 'əʊ':'oʊ', 'eə':'ɛə'}));
  function tip(symbol) {
    if (typeof symbol !== 'string') return '';
    const base = symbol.replace(/ː$/, '');
    return tips.get(aliases.get(base) || base) || '';
  }

  function ipa(phone) {
    if (typeof phone !== 'string') return '';
    const value = phone.trim().replace(/^\/(.+)\/$|^\[(.+)\]$/, '$1$2')
      .replaceAll('ә', 'ə').replace(/[：:]/g, 'ː');
    const key = value.toLowerCase();
    if (codes.has(key)) return codes.get(key);
    if (/^(ih|uh|eh|ae|iy|uw|aa|ey|ay|oy|aw|ow)[012]$/.test(key)) return codes.get(key.slice(0,-1));
    if (/^[pbtdkgfvszmnlrw]$/.test(key)) return key;
    return tip(value) ? value : '';
  }

  window.oralPhones = Object.freeze({ipa, tip});
})();
