// 腾讯云智聆新版，英文句子和段落评测。每次录音单独建立一条连接。
// https://cloud.tencent.com/document/product/1774/107497
(() => {
  'use strict';

  const messages = {
    4002: '鉴权失败，请核对腾讯云凭证、口语评测权限和设备时间。临时凭证过期后需重新获取。',
    4003: '当前 AppID 未开通腾讯云口语评测（新版）。',
    4004: '腾讯云评测额度已用完，请检查资源包或付费设置。',
    4005: '腾讯云账号欠费，评测服务已暂停。',
    4006: '同时评测的请求过多，请稍后再试。',
    4007: '录音格式无法解码，请重新录音。',
    4008: '腾讯云接收录音超时，请检查网络后重试。',
    4011: '录音数据过大，请缩短录音后重试。',
    4014: '录音超过时长限制，请分句朗读。',
    4102: '评测文本无效，请检查这一句的英文内容。',
    4103: '本句含腾讯词典未收录的词，请调整术语读法或跳过此句。',
    4104: '本句超出评测词数限制，请拆成较短的句子。',
    4105: '录音中没有检测到人声，请检查麦克风后重读。',
    4106: '录音超过时长限制，请分句朗读。',
    4108: '未能识别有效语音，请靠近麦克风重读。',
    4110: '评测文本格式有误，请检查本句的特殊符号。',
    4111: '评测文本格式有误，请检查本句的特殊符号。',
    4114: '评测文本无效，请调整本句的朗读稿。',
    4115: '请确认本句的朗读稿为英文。',
  };

  const clean = value => typeof value === 'string' ? value.trim() : '';

  // 录音前提示和请求签名共用同一套分词规则。
  function plan(text) {
    text = clean(text);
    if (!text) return {error: '每条评测需要 1 至 120 个英文单词。'};
    const words = text.split(/\s+/, 121).length;
    if (words > 120) return {error: '这条超过 120 词，请拆分后再评测。'};
    return {words, mode: words <= 30 ? 1 : 2};
  }

  async function signedUrl(appid, secretId, secretKey, token, text, mode) {
    const timestamp = Math.floor(Date.now() / 1000);
    const params = {
      secretid: secretId,
      timestamp,
      expired: timestamp + 120,
      nonce: window.crypto.getRandomValues(new Uint32Array(1))[0] || 1,
      voice_id: window.crypto.randomUUID(),
      server_engine_type: '16k_en',
      eval_mode: mode,
      rec_mode: 1,
      voice_format: 0,
      text_mode: 0,
      // Request letter alignment only for English sentences. Count the original
      // text before adding this directive. Phone names stay in Tencent notation.
      ref_text: mode === 1 ? '{::cmd{F_P2L=true}}' + text : text,
      score_coeff: '2.0',
      sentence_info_enabled: 0,
    };
    if (token) params.token = token;

    // 签名使用未编码的原文，传输时才逐项编码。SecretKey 始终留在本地。
    const path = 'soe.cloud.tencent.com/soe/api/' + appid + '?';
    const keys = Object.keys(params).sort();
    const raw = path + keys.map(k => k + '=' + params[k]).join('&');
    const encoder = new TextEncoder();
    const key = await window.crypto.subtle.importKey(
      'raw', encoder.encode(secretKey), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']
    );
    const mac = await window.crypto.subtle.sign('HMAC', key, encoder.encode(raw));
    const signature = btoa(String.fromCharCode(...new Uint8Array(mac)));
    const query = keys.map(k => k + '=' + encodeURIComponent(params[k])).join('&');
    return 'wss://' + path + query + '&signature=' + encodeURIComponent(signature);
  }

  async function assess({ appid, secretId, secretKey, token, text, pcm, signal }) {
    const aborted = () => new DOMException('评测已取消。', 'AbortError');
    if (signal?.aborted) throw aborted();
    appid = String(appid ?? '').trim();
    secretId = clean(secretId);
    secretKey = clean(secretKey);
    token = clean(token);
    text = clean(text);
    if (!/^\d+$/.test(appid) || !secretId || !secretKey) {
      throw new Error('请填写数字 AppID、SecretId 和 SecretKey。');
    }
    const {mode, error} = plan(text);
    if (error) throw new Error(error);
    if (!(pcm instanceof Int16Array) || !pcm.length || pcm.length > 16000 * 60) {
      throw new Error('需要一段不超过 60 秒的有效录音。');
    }
    if (!window.crypto?.subtle || !window.crypto.randomUUID || !window.WebSocket) {
      throw new Error('浏览器不支持安全评测，请使用新版浏览器通过 HTTPS 或 localhost 打开。');
    }

    return new Promise((resolve, reject) => {
      let socket, timer, result;
      let sent = false;
      let done = false;

      function finish(error) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (socket) {
          socket.onmessage = socket.onerror = socket.onclose = null;
          socket.close();
        }
        if (error) reject(error);
        else resolve(result);
      }
      const cancel = () => finish(aborted());
      const failed = () => finish(new Error('腾讯云评测连接中断，请检查网络后重试。'));
      const invalid = () => finish(new Error('腾讯云未返回有效评测结果，请重试。'));

      function receive(event) {
        if (done) return;
        let response;
        try {
          response = JSON.parse(event.data);
        } catch {
          return invalid();
        }
        if (!Number.isInteger(response?.code)) return invalid();
        const { code, final } = response;
        // 不展示服务端 message 或底层异常，其中可能包含请求参数。
        if (code !== 0) {
          const error = new Error(messages[code] || '腾讯云评测失败，请稍后重试。');
          error.code = code;
          return finish(error);
        }
        if (!sent) {
          // WebSocket 打开后还要等服务端鉴权成功。录音模式只发一个二进制帧。
          if (final === 1 || response.result) return invalid();
          sent = true;
          clearTimeout(timer);
          timer = setTimeout(() => finish(new Error('等待腾讯云评分超时，请重试。')), 30000);
          try {
            socket.send(pcm);
            socket.send('{"type":"end"}');
          } catch {
            failed();
          }
          return;
        }

        // 有的响应将 result 和 final 分两次发送。
        if (response.result != null) {
          let value = response.result;
          if (typeof value === 'string') {
            try {
              value = JSON.parse(value);
            } catch {
              return invalid();
            }
          }
          if (!Number.isFinite(value?.PronAccuracy)) return invalid();
          result = value;
        }
        if (final === 1) {
          if (result) finish();
          else invalid();
        }
      }

      signal?.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(() => finish(new Error('连接腾讯云超时，请检查网络后重试。')), 12000);
      signedUrl(appid, secretId, secretKey, token, text, mode).then(url => {
        if (done) return;
        try {
          socket = new window.WebSocket(url);
          socket.onmessage = receive;
          socket.onerror = socket.onclose = failed;
        } catch {
          failed();
        }
      }, () => finish(new Error('无法生成腾讯云请求签名，请检查浏览器和凭证设置。')));
    });
  }

  window.soe = Object.freeze({ assess, plan });
})();
