const { test } = require('node:test');
const assert = require('node:assert/strict');
const { initialPtt, stepPtt } = require('../src/main/input/pttMachine.ts');
const { Conversation } = require('../src/main/ai/conversation.ts');
const { createSecrets } = require('../src/main/settings/secretsCore.ts');
const { VoiceController } = require('../src/main/voice/controller.ts');

function gesture(events) {
  let state = initialPtt(); const actions = [];
  for (const [key, down, now] of events) {
    const result = stepPtt(state, { key, down, now }, ['Control', 'Meta']);
    state = result.state; if (result.action) actions.push(result.action);
  }
  return { state, actions };
}
for (const release of ['Control', 'Meta']) {
  test('PTT stops on either modifier release: ' + release, () => {
    assert.deepEqual(gesture([['Control',true,0],['Meta',true,100],[release,false,400]]).actions, ['start','stop']);
  });
}
test('PTT too-short, key repeats, extra-key cancellation, and re-arm', () => {
  assert.deepEqual(gesture([['Meta',true,0],['Control',true,1],['Control',true,50],['Meta',false,100]]).actions, ['start','tooShort']);
  const result = gesture([['Control',true,0],['Meta',true,1],['D',true,200],['D',false,210],
    ['Control',false,300],['Control',true,310],['Control',false,320],['Meta',false,330],
    ['Meta',true,400],['Control',true,410],['Meta',false,800]]);
  assert.deepEqual(result.actions, ['start','cancel','start','stop']);
});
test('PTT does not arm when an unrelated key was already held', () => {
  assert.deepEqual(gesture([['A',true,0],['Control',true,10],['Meta',true,20]]).actions, []);
});
test('conversation trims, copies context, and resets at five minutes', () => {
  let count = 0; const session = new Conversation(() => String(++count));
  assert.deepEqual(session.begin(100), { id:'1',fresh:true });
  for (let i = 0; i < 15; i++) session.add({ role:i%2?'assistant':'user',content:String(i) }, 100+i);
  assert.deepEqual(session.context().map(x=>x.content), Array.from({length:10},(_,i)=>String(i+5)));
  const copy = session.context(); copy[0].content = 'mutated';
  assert.equal(session.context()[0].content, '5');
  assert.equal(session.begin(200).fresh, false);
  assert.deepEqual(session.begin(300200), { id:'2',fresh:true });
  assert.equal(session.context().length, 0);
});
test('an open conversation survives long reading; History continuation restores bounded text context and identity', () => {
  const session = new Conversation(() => 'fresh', 4, Infinity);
  assert.equal(session.begin(10).id, 'fresh'); session.add({ role: 'user', content: 'Explain this' }, 10);
  assert.equal(session.begin(3_600_000).fresh, false); assert.equal(session.context()[0].content, 'Explain this');
  session.restore('saved', Array.from({length:8}, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: String(i) })), 3_600_000);
  assert.equal(session.begin(7_200_000).id, 'saved'); assert.deepEqual(session.context().map(m => m.content), ['4','5','6','7']);
  session.reset(); assert.equal(session.begin(7_200_001).fresh, true); assert.deepEqual(session.context(), []);
});
test('secrets encrypted round-trip, hasKey, delete and no plaintext fallback', () => {
  const saved = new Map();
  let available = true;
  const cipher = {
    isEncryptionAvailable: () => available,
    encryptString: text => Buffer.from([...Buffer.from(text)].map(x=>x^0xa7)),
    decryptString: bytes => Buffer.from([...bytes].map(x=>x^0xa7)).toString(),
  };
  const secrets = createSecrets(cipher, { read:key=>saved.get(key), write:(key,value)=>saved.set(key,value), remove:key=>saved.delete(key) });
  assert.equal(secrets.hasKey('groq'),false);
  assert.equal(secrets.getKey('groq'),undefined);
  secrets.setKey('groq','test-secret-value');
  assert.equal(secrets.getKey('groq'),'test-secret-value');
  assert.ok(!saved.get('groq').includes('test-secret-value'));
  assert.equal(secrets.hasKey('groq'),true);
  available = false;
  assert.throws(()=>secrets.setKey('moonshot','secret'), /encryption/);
  assert.equal(saved.has('moonshot'),false);
  assert.throws(()=>secrets.getKey('groq'), /encryption/);
  secrets.deleteKey('groq'); assert.equal(secrets.hasKey('groq'),false);
});
function fixture(overrides={}) {
  const events=[], messages=[], escape=[];
  const deps = {
    emit:event=>events.push(event),
    getKey:()=> 'mock-key',
    transcribe:async()=> 'Hello',
    ask:async(_messages,_key,_signal,onDelta)=> { onDelta('Hi'); return 'Hi'; },
    history:{ createConversation:()=>{},addMessage:(...args)=>messages.push(args) },
    conversation:new Conversation(()=> 'conversation'),
    setEscape:active=>escape.push(active),
    ...overrides,
  };
  return { controller:new VoiceController(deps),events,messages,escape };
}
test('voice and typed follow-ups share context and history, while pending requests block a second typed send', async () => {
  const contexts=[]; const f=fixture({ask:async(messages,_key,_signal,delta)=>{contexts.push(messages);delta('The explanation.');return 'The explanation.';}});
  const first=f.controller.start();assert.equal(f.controller.canSubmitText(),false);f.controller.stop();await f.controller.submit(first,new ArrayBuffer(8));
  assert.equal(f.controller.canSubmitText(),true);await f.controller.submitText('Give me the shortest fix.');
  assert.deepEqual(contexts[1].map(m=>m.content),['Hello','The explanation.','Give me the shortest fix.']);
  assert.ok(f.events.some(e=>e.type==='text:start'));assert.deepEqual(new Set(f.events.filter(e=>e.type==='conversation:started').map(e=>e.conversationId)),new Set(['conversation']));
  assert.deepEqual(new Set(f.messages.map(row=>row[0])),new Set(['conversation']));
  await f.controller.shutdown();
});

test('Stop speech leaves the answer running, ignores stale requests, and allows speech on the next question', async () => {
  let delta, finish, signal, cancelled = 0;
  const spoken = [];
  const f = fixture({ settings: () => ({ ttsEnabled: true, voiceId: 'test' }),
    tts: { start: id => spoken.push(id), push: () => {}, finish: () => {}, cancel: () => cancelled++ },
    ask: (_messages, _key, currentSignal, onDelta) => {
      delta = onDelta; signal = currentSignal; return new Promise(resolve => { finish = resolve; });
    } });
  const first = f.controller.start(); f.controller.stop();
  const pending = f.controller.submit(first, new ArrayBuffer(8)); await new Promise(resolve => setImmediate(resolve));
  delta('Read this.'); assert.deepEqual(spoken, [first]);
  const before = cancelled; f.controller.mute(first + 100); assert.equal(cancelled, before);
  f.controller.mute(first); assert.equal(signal.aborted, false, 'audio stop does not cancel the model');
  delta(' And this.'); finish('Read this. And this.'); await pending;
  assert.ok(f.events.some(event => event.type === 'llm:done' && event.id === first));
  assert.ok(f.messages.some(row => row[1] === 'assistant' && row[2] === 'Read this. And this.'));
  const next = f.controller.start(); f.controller.stop();
  const following = f.controller.submit(next, new ArrayBuffer(8)); await new Promise(resolve => setImmediate(resolve));
  delta('Next answer.'); assert.deepEqual(spoken, [first, next]);
  const activeCancellations = cancelled; f.controller.mute(first); assert.equal(cancelled, activeCancellations);
  finish('Next answer.'); await following; f.controller.playback(next, 'ended'); await f.controller.shutdown();
});

for (const [utterance,expected] of [['yes','approved'],['no','denied'],['no, open Firefox instead','new-request']]) {
  test('voice approval resumes or replaces pending interaction: '+utterance,async()=>{
    const {ApprovalBroker}=require('../src/main/tools/approval.ts');
    let controller,asks=0,parentSignal,decision;const transcripts=['Open Spotify',utterance];
    const broker=new ApprovalBroker(card=>controller.presentApproval(card),(card,d)=>controller.approvalDecision(card,d));
    const f=fixture({approvals:broker,transcribe:async()=>transcripts.shift(),ask:async(_m,_k,signal,delta)=>{
      asks++;if(asks===1){parentSignal=signal;delta('I can open it.');decision=await broker.request('open_app','Open "Spotify"?',{name:'Spotify'},false,signal);signal.throwIfAborted();delta(' Finished.');return 'I can open it. Finished.';}
      delta('New request.');return 'New request.';
    }});controller=f.controller;
    const first=controller.start();controller.stop();const pending=controller.submit(first,new ArrayBuffer(8));await new Promise(r=>setImmediate(r));
    assert.ok(broker.current);assert.equal(controller.canSubmitText(),false,'typing cannot dismiss a pending permission');const second=controller.start();assert.equal(parentSignal.aborted,false,'PTT preserves pending approval for voice classification');controller.stop();
    await controller.submit(second,new ArrayBuffer(8));await pending;
    assert.equal(decision,expected==='approved'?'approved':'denied');assert.equal(asks,expected==='new-request'?2:1);
    assert.equal(broker.current,undefined);assert.equal(f.escape.at(-1),false);
    if(expected==='new-request'){assert.equal(parentSignal.aborted,true);assert.ok(f.messages.some(m=>m[1]==='assistant'&&m[5]===true));}
    else assert.ok(f.events.some(e=>e.type==='approval:resume'&&e.id===first));
    await controller.shutdown();
  });
}
for (const typed of [false,true]) test(`${typed?'Typed':'Voice'} questions and ambiguity preserve the pending action without another model call`,async()=>{
  const {ApprovalBroker}=require('../src/main/tools/approval.ts');let controller,asks=0,decision,signal;
  const transcripts=['Save a note','Where will it go?','maybe','yes'];
  const broker=new ApprovalBroker(card=>controller.presentApproval(card),(card,d)=>controller.approvalDecision(card,d));
  const f=fixture({approvals:broker,transcribe:async()=>transcripts.shift(),ask:async(_m,_k,s)=>{
    asks++;signal=s;decision=await broker.request('create_note','Create and open "Plan.md" in Documents/Kite Notes?',{title:'Plan',content:'Fixture'},false,s);return 'Finished.';
  }});controller=f.controller;
  const id=controller.start();controller.stop();const pending=controller.submit(id,new ArrayBuffer(8));await new Promise(r=>setImmediate(r));
  const original=broker.current.approvalId;
  for(const text of ['Where will it go?','maybe']) {
    if(typed) {assert.equal(controller.canSubmitText(original),true);assert.equal(controller.canSubmitText('old-card'),false);await controller.submitText(text);}
    else {const reply=controller.start();controller.stop();await controller.submit(reply,new ArrayBuffer(8));}
    assert.equal(signal.aborted,false);assert.equal(broker.current.approvalId,original);assert.equal(asks,1);assert.equal(decision,undefined);
  }
  assert.ok(f.events.some(e=>e.type==='approval:reply'&&e.id===id&&/Documents → Kite Notes/.test(e.text)));
  if(typed)await controller.submitText('yes');else {const reply=controller.start();controller.stop();await controller.submit(reply,new ArrayBuffer(8));}
  await pending;assert.equal(decision,'approved');await controller.shutdown();
});
test('a changed instruction cancels the old proposal and needs approval of the revised action',async()=>{
  const {ApprovalBroker}=require('../src/main/tools/approval.ts');let controller,asks=0;const decisions=[],contexts=[];
  const broker=new ApprovalBroker(card=>controller.presentApproval(card),(card,d)=>{decisions.push(d);controller.approvalDecision(card,d);});
  const f=fixture({approvals:broker,ask:async(_m,_k,s,_delta,_model,_tools,context)=>{
    contexts.push(context);asks++;await broker.request('open_app',asks===1?'Open "Spotify"?':'Open "Firefox"?',{name:asks===1?'Spotify':'Firefox'},false,s);s.throwIfAborted();return 'Opened.';
  }});controller=f.controller;
  const original=controller.submitText('Open Spotify');await new Promise(r=>setImmediate(r));const old=broker.current.approvalId;
  const changed=controller.submitText('no, open Firefox instead');await new Promise(r=>setImmediate(r));
  assert.deepEqual(decisions,['denied']);assert.equal(asks,2);assert.match(contexts[1],/cancelled proposal: Open "Spotify"/);assert.notEqual(broker.current.approvalId,old);
  assert.equal(controller.decideApproval(old,true),false);assert.match(broker.current.summary,/Firefox/);
  controller.decideApproval(broker.current.approvalId,true);await Promise.all([original,changed]);assert.deepEqual(decisions,['denied','approved']);await controller.shutdown();
});
test('postponed permission cannot be approved by a typed yes, and voice confirmation cannot approve a replaced card',async()=>{
  const {ApprovalBroker}=require('../src/main/tools/approval.ts');let controller,finishTranscript,decision;
  const broker=new ApprovalBroker(card=>controller.presentApproval(card),(card,d)=>controller.approvalDecision(card,d));
  const f=fixture({approvals:broker,transcribe:()=>new Promise(r=>{finishTranscript=r;}),ask:async(_m,_k,s)=>{decision=await broker.request('write_clipboard','Copy?',{text:'Fixture'},false,s);return 'Finished.';}});controller=f.controller;
  const pending=controller.submitText('Copy this');await new Promise(r=>setImmediate(r));
  await controller.manageApproval(broker.current.approvalId,'later');await controller.submitText('yes');assert.equal(decision,undefined);assert.equal(broker.current.state,'postponed');
  await controller.manageApproval(broker.current.approvalId,'review');const reply=controller.start();controller.stop();const confirming=controller.submit(reply,new ArrayBuffer(8));await new Promise(r=>setImmediate(r));
  // A read-only refresh finishes while speech is being transcribed; the earlier yes must not apply to it.
  await broker.review(broker.current.approvalId);finishTranscript('yes');await confirming;
  assert.equal(f.events.some(e=>e.type==='tool:approvalRequired'&&e.id===reply),false,'refresh belongs to the parent action, not the recording');
  assert.equal(decision,undefined);assert.ok(f.events.some(e=>e.type==='approval:reply'&&/changed while you were speaking/.test(e.text)));
  controller.decideApproval(broker.current.approvalId,false);await pending;await controller.shutdown();
});
test('Escape during voice confirmation denies parent and cancels recording',async()=>{
  const {ApprovalBroker}=require('../src/main/tools/approval.ts');let controller,decision;
  const broker=new ApprovalBroker(card=>controller.presentApproval(card),(card,d)=>controller.approvalDecision(card,d));
  const f=fixture({approvals:broker,ask:async(_m,_k,signal)=>{decision=await broker.request('read_clipboard','Let me read your clipboard?',{},false,signal);signal.throwIfAborted();return '';}});controller=f.controller;
  const id=controller.start();controller.stop();const pending=controller.submit(id,new ArrayBuffer(8));await new Promise(r=>setImmediate(r));
  controller.start();controller.cancel('voice:aborted');await pending;assert.equal(decision,'denied');assert.equal(broker.current,undefined);assert.equal(f.escape.at(-1),false);await controller.shutdown();
});
test('interaction persists transcript before reply and releases Escape on completion', async () => {
  const f=fixture(), id=f.controller.start(); f.controller.stop();
  await f.controller.submit(id,new ArrayBuffer(8));
  assert.deepEqual(f.messages.map(x=>x[1]),['user','assistant']);
  assert.deepEqual(f.events.map(x=>x.type),['ptt:start','ptt:stop','voice:thinking','voice:transcript','conversation:started','llm:delta','llm:done']);
  assert.deepEqual(f.escape,[true,false]);
  assert.ok(f.events.at(-1).timing.totalMs>=0);
});
test('tap/silence and empty transcript never invoke the LLM', async () => {
  let calls=0;
  const f=fixture({transcribe:async()=>{calls++;return '   ';},ask:async()=>{throw Error('must not call');}});
  f.controller.start(); f.controller.cancel('ptt:tooShort'); assert.equal(calls,0);
  const silent=f.controller.start(); f.controller.stop(); f.controller.audioResult(silent,'empty'); assert.equal(calls,0);
  const id=f.controller.start(); f.controller.stop(); await f.controller.submit(id,new ArrayBuffer(8));
  assert.equal(calls,1); assert.equal(f.events.at(-1).type,'voice:empty'); assert.equal(f.messages.length,0);
});
test('new hold aborts old stream; late deltas and completion cannot affect new interaction', async () => {
  let resolveOld, delta, signal;
  const f=fixture({ask:(_messages,_key,s,onDelta)=>{signal=s;delta=onDelta;return new Promise(resolve=>{resolveOld=resolve;});}});
  const old=f.controller.start();f.controller.stop();
  const pending=f.controller.submit(old,new ArrayBuffer(8));
  await new Promise(resolve=>setImmediate(resolve));
  const newer=f.controller.start();
  assert.equal(signal.aborted,true);
  delta('stale'); resolveOld('stale'); await pending;
  assert.equal(f.events.filter(e=>e.type==='llm:delta').length,0);
  assert.equal(f.events.at(-1).id,newer);
  assert.equal(f.escape.at(-1),true,'old finally must not release new Escape');
  await f.controller.submit(old,new ArrayBuffer(8));
  f.controller.cancel('voice:aborted');
  assert.equal(f.escape.at(-1),false);
});
test('missing key and provider 429 are friendly, sanitized failures', async () => {
  const missing=fixture({getKey:()=>undefined});
  const id=missing.controller.start();missing.controller.stop(); await missing.controller.submit(id,new ArrayBuffer(8));
  assert.match(missing.events.at(-1).title,/Groq key/);
  assert.equal(missing.events.at(-1).settings,true);
  const failed=fixture({transcribe:async()=>{throw {statusCode:429,headers:{authorization:'SECRET'}};}});
  const next=failed.controller.start();failed.controller.stop(); await failed.controller.submit(next,new ArrayBuffer(8));
  assert.match(failed.events.at(-1).title,/rate-limited/);
  assert.ok(!JSON.stringify(failed.events).includes('SECRET'));
  assert.equal(failed.escape.at(-1),false);
});

test('installed AI SDK sends WebM to Groq and streams Kimi instant-mode text', async () => {
  const { transcribeAudio } = require('../src/main/ai/transcribe.ts');
  const { ask } = require('../src/main/ai/ask.ts');
  const original = global.fetch;
  const requests = [];
  let emptyTranscript = false;
  global.fetch = async (url, options) => {
    requests.push({ url:String(url), options });
    if (String(url).includes('groq.com')) return new Response(JSON.stringify({ text:emptyTranscript?'':'Hello',language:'english',duration:1,x_groq:{id:'test'} }), { headers:{'content-type':'application/json'} });
    const chunks = [
      {id:'test',created:1,model:'kimi-k2.6',choices:[{index:0,delta:{role:'assistant',content:'Hi there.'},finish_reason:null}]},
      {id:'test',created:1,model:'kimi-k2.6',choices:[{index:0,delta:{},finish_reason:'stop'}]},
    ];
    return new Response(chunks.map(chunk=>'data: '+JSON.stringify(chunk)+'\n\n').join('')+'data: [DONE]\n\n', {headers:{'content-type':'text/event-stream'}});
  };
  try {
    const bytes = new Uint8Array([0x1a,0x45,0xdf,0xa3,0,0,0,0]);
    assert.equal(await transcribeAudio(bytes,'mock-groq',new AbortController().signal),'Hello');
    assert.equal(requests[0].options.body.get('model'),'whisper-large-v3-turbo');
    assert.match(requests[0].options.body.get('file').name,/\.webm$/);
    const deltas=[];
    assert.equal(await ask([{role:'user',content:'Hello'}],'mock-moonshot',new AbortController().signal,delta=>deltas.push(delta)),'Hi there.');
    const body=JSON.parse(requests[1].options.body);
    assert.equal(body.model,'kimi-k2.6');
    assert.equal(body.temperature,undefined);
    assert.equal(body.thinking.type,'disabled');
    assert.equal(body.stream,true);
    assert.deepEqual(deltas,['Hi there.']);
    emptyTranscript=true;
    assert.equal(await transcribeAudio(bytes,'mock-groq',new AbortController().signal),'');
  } finally { global.fetch=original; }
});

const { approvalAction } = require('../src/renderer/voice/approvalAction.ts');
test('approval buttons name the action they approve', () => {
  assert.equal(approvalAction({ toolName: 'open_app', summary: 'Open "Spotify"?' }), 'Open Spotify');
  assert.equal(approvalAction({ toolName: 'open_app', summary: 'Open "Microsoft Visual Studio Code Insiders"?' }), 'Open app', 'long names fall back');
  assert.equal(approvalAction({ toolName: 'open_app', summary: 'Find matching apps for "note"? No app will open until a match is chosen.' }), 'Find apps');
  assert.equal(approvalAction({ toolName: 'open_url', summary: 'Open github.com?' }), 'Open github.com');
  assert.equal(approvalAction({ toolName: 'type_text', summary: 'Paste "hi" into the currently focused app?' }), 'Paste text');
  assert.equal(approvalAction({ toolName: 'type_text', summary: 'Paste "hi" into Notepad — “Test note”?' }), 'Paste into Notepad');
  assert.equal(approvalAction({ toolName: 'show_me_how', summary: 'Guide you through "x" in Word?' }), 'Start guide');
  assert.equal(approvalAction({ toolName: 'something_new', summary: 'Do a new thing?' }), 'Allow');
});

const { approvalRisk } = require('../src/renderer/voice/approvalAction.ts');
test('sensitive approvals say what leaves the PC and which model receives it', () => {
  const models = [{ provider: 'anthropic', id: 'sonnet', label: 'Claude Sonnet 5', supportsVision: false, supportsTools: true, tier: 'flagship' },
    { provider: 'moonshot', id: 'k25', label: 'Kimi K2.5', supportsVision: true, supportsTools: true, tier: 'flagship' }];
  const snapshot = { settings: { model: { provider: 'anthropic', id: 'sonnet' }, visionModel: { provider: 'moonshot', id: 'k25' } }, models, voices: [], keys: { anthropic: true, moonshot: true } };
  assert.deepEqual(approvalRisk({ toolName: 'open_app', input: {} }, snapshot), { sensitive: false });
  assert.equal(approvalRisk({ toolName: 'read_screen', input: {} }, snapshot).flow, 'A screenshot of this display will be sent to Kimi K2.5.');
  assert.match(approvalRisk({ toolName: 'read_clipboard', input: {} }, snapshot).flow, /sent to Claude Sonnet 5\.$/);
  assert.match(approvalRisk({ toolName: 'type_text', input: {} }, snapshot).flow, /Nothing leaves this PC\./);
  assert.match(approvalRisk({ toolName: 'show_me_how', input: { app: 'Word' } }, snapshot).flow, /controls in Word on this PC.*screenshot of Word to Kimi K2\.5/);
  assert.equal(approvalRisk({ toolName: 'do_task', input: { app: 'Notepad' } }, snapshot).flow, 'Each step sends Notepad’s controls and their text to Claude Sonnet 5.');
  // Without any vision-capable model, the card still says something true.
  const noVision = { ...snapshot, keys: { anthropic: true, moonshot: false } };
  assert.match(approvalRisk({ toolName: 'read_screen', input: {} }, noVision).flow, /your vision model/);
});

const { dayLabel, duration, markLabel, snippetParts, toolLine } = require('../src/renderer/components/historyText.ts');
test('history reads in people’s words: days, marks, tools, and matches', () => {
  const now = new Date(2026, 9, 1, 15, 0).getTime(), hour = 3_600_000;
  assert.equal(dayLabel(now - hour, now), 'Today');
  assert.equal(dayLabel(now - 24 * hour, now), 'Yesterday');
  assert.equal(dayLabel(now - 3 * 24 * hour, now), new Date(now - 3 * 24 * hour).toLocaleDateString(undefined, { weekday: 'long' }));
  assert.doesNotMatch(dayLabel(now - 40 * 24 * hour, now), /\//, 'older dates are written out, not 9/1/2026');
  assert.equal(duration(120), '120 ms'); assert.equal(duration(1440), '1.4 s');
  assert.equal(markLabel(JSON.stringify({ marks: [{ markType: 'enclosure' }, { markType: 'tap' }, { markType: 'enclosure' }] })), 'Circled, Tapped');
  assert.equal(markLabel(null), null); assert.equal(markLabel('not json'), 'Looked at your screen');
  assert.equal(toolLine({ tool: 'create_note', decision: 'approved', error: null }), 'Saved a note · you approved');
  assert.equal(toolLine({ tool: 'open_app', decision: 'denied', error: null }), 'Didn’t open an app · you declined');
  assert.equal(toolLine({ tool: 'type_text', decision: 'approved', error: 'Focus lost' }), 'Tried to paste text · it didn’t work');
  assert.equal(toolLine({ tool: 'get_datetime', decision: 'auto', error: null }), 'Checked the time · no approval needed');
  assert.deepEqual(snippetParts('…the \u0002kite\u0003 flew \u0002high\u0003'), [{ text: '…the ', match: false }, { text: 'kite', match: true }, { text: ' flew ', match: false }, { text: 'high', match: true }]);
});

test('a voice turn keeps its captured reply target and model when selection changes during transcription', async () => {
  let transcribe, selected = {kind:'guide',id:1}, model = {provider:'moonshot',id:'first'};
  const calls = [], paused = [];
  const f = fixture({
    transcribe: () => new Promise(resolve => { transcribe = resolve; }),
    settings: () => ({model,ttsEnabled:false}),
    describe: value => ({...value,label:value.id,supportsTools:true,supportsVision:false}),
    tools: () => { if (!calls.length) assert.fail('explaining a guide must not expose replacement tools'); },
    guide: {resolve: explicit => explicit || selected,command: () => undefined,prepare: target => paused.push(target),context: target => 'Guide '+target.id,label: target => 'Guide '+target.id},
    ask: async(messages,_key,_signal,delta,usedModel,_tools,context) => {calls.push({messages,usedModel,context});delta('Use Insert to add content.');return 'Use Insert to add content.';}
  });
  const id = f.controller.start(); f.controller.stop(); const pending = f.controller.submit(id,new ArrayBuffer(8));
  await new Promise(resolve => setImmediate(resolve)); selected = {kind:'board',id:2}; model = {provider:'groq',id:'second'}; transcribe('Why this tab?'); await pending;
  assert.deepEqual(paused,[{kind:'guide',id:1}]); assert.equal(calls[0].context,'Guide 1'); assert.equal(calls[0].usedModel.id,'first');
  assert.match(calls[0].messages.at(-1).content,/Reply target: Guide 1/); assert.equal(f.events.find(e => e.type === 'llm:delta').modelLabel,'first');
  await f.controller.submitText('Next question',[],undefined,{kind:'conversation'});
  assert.equal(calls[1].usedModel.id,'second'); await f.controller.shutdown();
});

test('board explanations retain selected elements, pause one board and do not run tools', async () => {
  const board = {kind:'board',id:5,selection:['sail'],revision:'7'}, seen = [];
  const f = fixture({
    settings: () => ({model:{provider:'moonshot',id:'board-chat'},ttsEnabled:false}),
    describe: value => ({...value,label:'Board chat',supportsTools:true,supportsVision:true}),
    tools: () => assert.fail('an explanation must not edit or replace a board'),
    guide: {resolve: target => target, command: () => undefined, prepare: target => seen.push(['pause',target]), context: target => 'Selected '+target.selection.join(','),
      marks: (_ids,target) => 'Selected '+target.selection.join(','), image: async(_signal,target) => {seen.push(['image',target]);return undefined;}},
    ask: async(messages,_key,_signal,delta,_model,_tools,context) => {assert.match(messages.at(-1).content,/Selected sail/);assert.equal(context,'Selected sail');delta('The sail catches wind.');return 'The sail catches wind.';}
  });
  await f.controller.submitText('Why this?',[],undefined,board);assert.deepEqual(seen,[['pause',board],['image',board]]);await f.controller.shutdown();
});

test('voice board marks bind to the board from the hold, not a later replacement or the generic conversation', async () => {
  const first = {kind:'board',id:10}, bound = {kind:'board',id:10,selection:['sail'],revision:'4'}, captures=[];
  const f=fixture({
    guide:{resolve:()=>({kind:'conversation'}),markTarget:()=>first,bindMarks:(capture,ids)=>{captures.push({capture,ids});return bound;},command:(_text,target)=>{assert.deepEqual(target,bound);return 'The selected sail catches wind.';},context:()=>undefined,marks:(_ids,target)=>'Sail on board '+target.id},
    ask:()=>assert.fail('marked reply was handled locally')
  });
  const id=f.controller.start();f.controller.stop();await f.controller.submit(id,new ArrayBuffer(8),[],['sail']);
  assert.deepEqual(captures,[{capture:first,ids:['sail']}]);assert.match(f.messages.find(row=>row[1]==='assistant')[2],/selected sail/);await f.controller.shutdown();
});
