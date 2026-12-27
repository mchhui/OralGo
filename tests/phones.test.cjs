'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const window = {};
vm.runInNewContext(readFileSync(require.resolve('../phones.js'), 'utf8'), {window});
const {ipa, tip} = window.oralPhones;

test('English SOE consonants and vowels map to supported symbols with short coaching tips', () => {
  const samples = [
    ['th ih ng k', 'θ ɪ ŋ k'], ['n iy d z', 'n i d z'],
    ['sh zh ch jh dh hh y', 'ʃ ʒ tʃ dʒ ð h j'],
    ['p b t d k g f v s z m n l r w', 'p b t d k g f v s z m n l r w'],
    ['uh eh ae uw aa ey ay oy aw ow', 'ʊ e æ u ɑ eɪ aɪ ɔɪ aʊ oʊ'],
    ['ih,r eh,r uh,r', 'ɪə ɛə ʊə']
  ];
  for (const [input, expected] of samples) {
    assert.equal(input.split(' ').map(ipa).join(' '), expected);
    for (const sym of expected.split(' ')) {
      assert.equal(ipa(sym), sym);
      assert.ok(tip(sym).length > 0 && tip(sym).length <= 30);
    }
  }
  assert.match(tip('θ'), /齿间/);
  assert.match(tip('z'), /声带/);
});

test('preserves explicit IPA, understands length marks, casing and stress-bearing codes', () => {
  for (const [raw, expected] of [
    ['  TH ', 'θ'], ['AY1', 'aɪ'], ['AH0', 'ə'], ['AH1', 'ʌ'], ['ER0', 'ɚ'],
    ['[i:]', 'iː'], ['/uː/', 'uː'], ['әʊ', 'əʊ'], ['oʊ', 'oʊ'], ['ɛ', 'ɛ'],
    ['dʒ', 'dʒ'], ['ɹ', 'ɹ'], ['ɡ', 'ɡ'], ['ɑː', 'ɑː']
  ]) {
    assert.equal(ipa(raw), expected);
    assert.ok(tip(expected));
  }
});

test('ambiguous SOE vowels and unrecognized values never become invented IPA or advice', () => {
  for (const value of ['ah', 'ao', 'er', 'AH', 'sil', 'sp', 'TH4', 'unknown', 'constructor',
    '__proto__', '<b>θ</b>', '', null, undefined, {}, 0]) {
    assert.equal(ipa(value), '');
    assert.equal(tip(value), '');
  }
});
