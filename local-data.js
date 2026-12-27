// This database is independent of the book schema and lesson exports.
(() => {
  'use strict';
  let opening;
  function open() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const request = indexedDB.open('oralgo-local', 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore('credentials');
          request.result.createObjectStore('ipa');
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); opening = null; };
          db.onclose = () => { opening = null; };
          resolve(db);
        };
      }).catch(e => { opening = null; throw e; });
    }
    return opening;
  }

  async function transact(store, mode, run) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      tx.onabort = () => reject(tx.error || new Error('本机存储不可用'));
      try {
        const result = run(tx.objectStore(store));
        tx.oncomplete = () => resolve(result?.result);
      } catch (e) {
        tx.abort();
        reject(e);
      }
    });
  }

  // A non-exportable key prevents plaintext storage. Same-origin scripts can
  // still use the stored CryptoKey, as is necessary for automatic restoration.
  const encoder = new TextEncoder();
  async function seal(name, value) {
    const key = await crypto.subtle.generateKey({name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData:encoder.encode(name)},
      key, encoder.encode(JSON.stringify(value)));
    return {key, iv, data};
  }

  async function readSecret(name) {
    const record = await transact('credentials', 'readonly', store => store.get(name));
    if (!record) return null;
    const data = await crypto.subtle.decrypt({
      name:'AES-GCM', iv:record.iv, additionalData:encoder.encode(name)
    }, record.key, record.data);
    return JSON.parse(new TextDecoder().decode(data));
  }

  // Prepare both records before starting a transaction. Null means delete.
  async function changeSecrets(changes) {
    if (!Object.keys(changes).length) return;
    const entries = await Promise.all(Object.entries(changes).map(async ([name, value]) =>
      [name, value === null ? null : await seal(name, value)]));
    await transact('credentials','readwrite', store => {
      for (const [name, record] of entries) {
        if (record === null) store.delete(name);
        else store.put(record, name);
      }
    });
  }

  window.oralData = Object.freeze({
    readSecret, changeSecrets,
    getIPA: word => transact('ipa','readonly', store => store.get(word)),
    putIPA: (word, ipa) => transact('ipa','readwrite', store => store.put(ipa, word)),
    countIPA: () => transact('ipa','readonly', store => store.count()),
    clearIPA: () => transact('ipa','readwrite', store => store.clear())
  });
})();
