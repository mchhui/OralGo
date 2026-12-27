// Bundled for both a dedicated worker (HTTPS) and a classic script (file:).
import {loadDictionary, loadFrequencies, lookupPronunciation, getCustomPronunciation} from '@ingglish/dictionary';
import {diagnoseUnknown, translateUnknown, isInitialism, translateAsAcronym} from '@ingglish/fallback';
import {registerIPA, arpabetToIPARaw} from '@ingglish/ipa';

registerIPA();
const ready = Promise.all([loadDictionary(), loadFrequencies()]);

function result(raw, source) {
  const ipa = raw.replaceAll('\u2060', '').trim();
  return ipa && !/[#\d/]/.test(ipa) ? {ipa, source} : null;
}

export async function pronounce(word) {
  await ready;
  const key = word.toLowerCase();
  // Don't confuse US and AI with the dictionary words "us" and "ai".
  if (/^[A-Z]{2,}$/.test(word) && isInitialism(word)) {
    return result(translateAsAcronym(word, 'ipa'), 'initialism');
  }
  const phones = lookupPronunciation(key);
  if (phones) {
    // Some older CMUdict entries include a trailing language annotation.
    const comment = phones.indexOf('#');
    const ipa = arpabetToIPARaw(comment < 0 ? phones : phones.slice(0, comment));
    return result(ipa, getCustomPronunciation(key) ? 'custom' : 'dictionary');
  }
  const match = diagnoseUnknown(key);
  if (!match) return null;
  return result(translateUnknown(key, 'ipa'), match.strategy);
}

if (typeof document === 'undefined') {
  self.onmessage = async ({data: {id, word}}) => {
    try { self.postMessage({id, answer: await pronounce(word)}); }
    catch { self.postMessage({id, error:true}); }
  };
}
