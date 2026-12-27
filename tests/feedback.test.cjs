'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {readFileSync} = require('node:fs');
const window = {};
for (const file of ['phones','feedback']) {
  vm.runInNewContext(readFileSync(require.resolve('../'+file+'.js'),'utf8'), {window});
}
const {evaluate,analyze,compare} = window.oralFeedback;
const api = (words,mode=1,score=74) => evaluate({
  SuggestedScore:score,PronAccuracy:80,PronCompletion:1,PronFluency:.87,Words:words,
  Token:'private', audio:'never store'
},75,mode);
const word = (text,start=0) => ({
  Word:text, MatchTag:0, PronAccuracy:92, PronFluency:.9,
  MemBeginTime:start, MemEndTime:start+300
});
const think = score => ({...word('think'),PhoneInfos:[
  {Phone:'th',ReferenceLetter:'th',PronAccuracy:score,MatchTag:0},
  {Phone:'ih',ReferenceLetter:'i',PronAccuracy:89,MatchTag:0}
]});

test('a weak sound in a high scoring word and all other issues survive storage',()=>{
  const saved = api([{...word('we'),PronAccuracy:50},think(43)]);
  const copy = JSON.parse(JSON.stringify(saved));
  assert.equal(copy.words[1].fluency,90);
  assert.equal(copy.fluency,87);
  assert.ok(!JSON.stringify(copy).includes('private'));
  const {issues,main} = analyze(copy,'We think.');
  assert.equal(issues.length,2);
  assert.equal(main.word,'think');
  assert.equal(main.pos,3);
  assert.equal(main.issue.kind,'phone');
  assert.deepEqual([...main.issue.range],[0,2]);
  assert.match(main.issue.title,/θ/);
  assert.ok(!main.issue.tip.includes('读成'));
});

test('omissions take priority and use the reference, insertions do not shift later words',()=>{
  const missed={...word(''),MatchTag:2,ReferenceWord:'both_1'};
  const s=api([word('we'),{...word('and'),MatchTag:1},missed,think(35)]);
  const a=analyze(s,'We both think.');
  assert.equal(a.main.word,'both');
  assert.equal(a.issues.length,3);
  assert.equal(a.rows[3].pos,8);
  assert.equal(a.rows[1].pos,undefined);
  assert.equal(a.rows[2].issue.kind,'missing');
});

test('ambiguous or missing letter alignments never highlight guessed letters',()=>{
  const weak={...word('that'),PhoneInfos:[{Phone:'t',ReferenceLetter:'t',PronAccuracy:52}]};
  assert.equal(analyze(api([weak]),'That').main.issue.range,null);
  const noMap=think(50);
  delete noMap.PhoneInfos[0].ReferenceLetter;
  assert.equal(analyze(api([noMap]),'Think').main.issue.range,null);
});

test('a very weak word outranks a borderline phone even without phone data',()=>{
  const s = api([{...word('we'),PronAccuracy:26},think(74)]);
  assert.equal(analyze(s,'We think.').main.word,'We');
});

test('unidentified insertions and spoken numerals do not consume later tokens',()=>{
  const s=api([{...word('*'),MatchTag:1},{...word('first'),ReferenceWord:'1st_0'},
    {...word('one'),MatchTag:4,PronAccuracy:0},think(49)]);
  const {rows,main}=analyze(s,'1st one think first.');
  assert.equal(main.word,'额外语音');
  assert.equal(main.score,null);
  assert.equal(rows[1].word,'first');
  assert.equal(rows[1].reference,'1st');
  assert.equal(rows[1].pos,undefined);
  assert.equal(rows[2].score,null);
  assert.equal(rows[2].issue.kind,'unknown');
  assert.equal(rows[3].pos,8);
});

test('valid inter-word gap is advisory only. Ignore punctuation, invalid times and absent phones',()=>{
  const s=api([word('we'),{...think(20),MemBeginTime:1200,MemEndTime:1520}],2,80);
  assert.equal(s.passed,true);
  assert.equal(s.words[1].phones,undefined);
  assert.match(analyze(s,'We think').title,/0\.9/);
  assert.equal(analyze(s,'We, think').issues.length,0);
  assert.equal(analyze(s,'We can think').issues.length,0);
  s.words[1].start=null;
  assert.equal(analyze(s,'We think').issues.length,0);
});

test('repeated and improved cues refer to the same occurrence of the same word',()=>{
  const prev=api([word('think'),think(35)]);
  const another=api([think(30),word('think')]);
  const same=api([word('think'),think(50)]);
  const improved=api([word('think'),think(93)],1,92);
  const text='Think, think.';
  for (const current of [another,same,improved]) compare(current,prev,text);
  assert.equal(another.repeat,undefined);
  assert.equal(same.repeat,true);
  assert.match(improved.improved,/θ/);
});

test('old records and unavailable values do not create phantom low scores',()=>{
  const old={score:77,words:[{word:'apple',score:55,mark:0},{word:'is',score:NaN}]};
  assert.equal(analyze(old,'Apple is').issues.length,1);
  const none=api([{Word:'word',PronAccuracy:-1,PronFluency:-1,PhoneInfos:[{Phone:'t',PronAccuracy:-1}]}]);
  assert.equal(none.words[0].score,null);
  assert.equal(none.words[0].fluency,null);
  assert.equal(analyze(none,'word').issues.length,0);
  assert.throws(()=>evaluate({SuggestedScore:99,PronAccuracy:72,PronCompletion:0},75,1));
});
