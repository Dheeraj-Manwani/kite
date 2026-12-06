const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(),'kite-voice-test-'));
app.setPath('userData',temporary);
require(path.join(__dirname,'../tests/register.cjs'));
app.whenReady().then(async () => {
  try {
    const { openSecrets } = require('../src/main/settings/secrets.ts');
    const { openDatabase } = require('../src/main/storage/database.ts');
    const { elkLayout,closeElkWorker } = require('../src/main/board/elk.ts');
    const laid=await elkLayout({id:'root',layoutOptions:{'elk.algorithm':'layered'},children:[{id:'a',width:160,height:80},{id:'b',width:160,height:80}],edges:[{id:'e',sources:['a'],targets:['b']}]});
    assert.ok(laid.children.every(n=>Number.isFinite(n.x)));closeElkWorker();
    const {formulaPaths,closeMathWorker}=require('../src/main/board/math.ts');
    try{const formula=await formulaPaths('\\frac{x^2}{2}=3');assert.ok(formula.paths.length>3);assert.ok(formula.box.width>0);}finally{closeMathWorker();}
    const key = 'smoke-test-key-not-a-provider-credential';
    const secrets = openSecrets();
    assert.equal(safeStorage.isEncryptionAvailable(),true);
    secrets.setKey('groq',key);
    const disk = fs.readFileSync(path.join(temporary,'settings.json'),'utf8');
    assert.ok(!disk.includes(key));
    assert.equal(openSecrets().getKey('groq'),key);
    secrets.deleteKey('groq');assert.equal(openSecrets().hasKey('groq'),false);
    const dbPath=path.join(temporary,'kite.db');
    let db=openDatabase(dbPath);
    db.createConversation('test',Date.now());
    db.addMessage('test','user','hello',{transcribeMs:12,firstTokenMs:0,totalMs:0});
    db.addMessage('test','assistant','hi',{transcribeMs:12,firstTokenMs:40,totalMs:90});
    db.close();db=openDatabase(dbPath);
    assert.deepEqual(db.recent().map(x=>[x.role,x.content]),[['user','hello'],['assistant','hi']]);
    const row = db.addMessage('test','assistant','partial',{transcribeMs:12,firstTokenMs:40,totalMs:90,ttsFirstAudioMs:50,voiceToVoiceMs:900},{provider:'anthropic',id:'claude-sonnet-5'},true);
    db.updateMessage(row,{transcribeMs:12,firstTokenMs:40,totalMs:110,ttsFirstAudioMs:50,voiceToVoiceMs:1000},true);
    assert.equal(db.recent().at(-1).interrupted,1);assert.equal(db.recent().at(-1).provider,'anthropic');assert.equal(db.voiceAverage(),1000);
    const reminder=db.addReminder(Date.now()+60000,'stretch after restart');
    const cancelled=db.addReminder(Date.now()+120000,'cancel me');assert.equal(db.cancelReminder(cancelled),true);
    const audit=db.beginTool(row,'open_app',{name:'Spotify'},'Open "Spotify"?',true);
    db.finishTool(audit,'timeout',{ok:false,message:'Nothing ran'},null,30000);
    db.close();db=openDatabase(dbPath);
    assert.equal(db.listReminders().length,1);assert.equal(db.listReminders()[0].id,reminder);
    assert.equal(db.claimReminder(reminder),true);assert.equal(db.claimReminder(reminder),false);assert.equal(db.listReminders().length,0);
    assert.equal(db.recentTools()[0].decision,'timeout');assert.equal(db.recentTools()[0].dry_run,1);assert.equal(db.recentTools()[0].message_id,row);
    // Memory (ADR 015): values encrypted with the OS, never plain text on disk, readable again after a restart.
    const { createMemory } = require('../src/main/memory/store.ts'), { osCipher } = require('../src/main/settings/secrets.ts');
    let memory=createMemory(db.memory,osCipher,{enabled:()=>true});
    assert.equal(memory.save({kind:'address',key:'home.pincode',label:'Home pincode',value:'411045',source:'smoke'}).ok,true);
    assert.equal(memory.save({kind:'profile',key:'profile.phone',label:'Card number',value:'4111 1111 1111 1111',source:'smoke'}).ok,false);
    db.close();
    for(const file of fs.readdirSync(temporary).filter(f=>f.startsWith('kite.db')))assert.ok(!fs.readFileSync(path.join(temporary,file)).includes('411045'),file);
    db=openDatabase(dbPath);memory=createMemory(db.memory,osCipher,{enabled:()=>true});
    assert.equal(memory.lookup('home.pincode'),'411045');assert.equal(memory.redact('pin 411045'),'pin {{home.pincode}}');
    assert.equal(memory.forget(memory.find('home.pincode').id),true);assert.equal(db.memory.list().length,0);
    db.annotate(row,{marks:[{markType:'tap',region:{x:-40,y:50,width:0,height:0}}]},35);
    db.attach(row,'fixture.jpg');
    assert.equal(db.recent().at(-1).capture_ms,35);assert.match(db.recent().at(-1).annotation_json,/tap/);
    assert.equal(db.listConversations('hello').length,1);
    assert.match(db.listConversations('hello')[0].snippet,/\u0002hello\u0003/i,'search results carry the matched words for highlighting');
    assert.equal(db.listConversations('')[0].snippet,undefined);
    assert.equal(db.listConversations('" OR injection').length,0);
    assert.ok(db.detail('test').messages.length>=3);
    // History knows which question kept a screenshot, and finds its marked overview (UX-74).
    assert.equal(db.detail('test').messages.find(m=>m.id===row).attachments,1);assert.equal(db.screenshot(row),'fixture.jpg');assert.equal(db.screenshot(row+999),null);
    assert.equal(db.voiceStats().voiceMedianMs, null); // interrupted voice sample is excluded
    // Saved boards survive restart, search labels, update in place, and cascade with their conversation.
    const saved={id:'board-fixture',messageId:row,title:'Handshake',lesson:{title:'Handshake',beats:[{say:'A SYN packet.',draw:[{id:'syn',type:'text',x:20,y:20,text:'SYN packet'}]}]},scene:[]};
    assert.equal(db.saveBoard(saved),true);db.boardThumbnail(saved.id,Buffer.from([137,80,78,71]));
    db.close();db=openDatabase(dbPath);
    assert.equal(db.readBoard(saved.id).lesson.beats[0].say,'A SYN packet.');assert.equal(db.listBoards('packet').length,1);
    assert.match(db.listBoards('Handshake')[0].thumbnail,/^data:image\/png;base64,/);
    assert.equal(db.listBoards('" OR injection').length,0);
    db.saveBoard({...saved,title:'TCP connection'});assert.equal(db.listBoards('Handshake').length,0);assert.equal(db.listBoards('TCP').length,1);
    const paths=db.deleteHistory('test');assert.deepEqual(paths,['fixture.jpg']);
    assert.equal(db.readBoard(saved.id),null);assert.equal(db.listBoards('packet').length,0);assert.equal(db.saveBoard(saved),false);
    db.boardThumbnail(saved.id,Buffer.from([1]));assert.equal(db.listBoards().length,0);
    assert.equal(db.listConversations('hello').length,0);assert.equal(db.detail('test').messages.length,0);assert.equal(db.recentTools().length,0);
    db.close();
    const { Database }=require('../src/main/storage/sqlite.ts');const legacyPath=path.join(temporary,'legacy.db');const legacy=new Database(legacyPath);
    legacy.exec(`CREATE TABLE conversations (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY, conversation_id TEXT, role TEXT, content TEXT, provider TEXT, model TEXT, created_at INTEGER, transcribe_ms REAL, first_token_ms REAL, total_ms REAL);
      INSERT INTO conversations VALUES ('legacy',1); INSERT INTO messages VALUES (1,'legacy','assistant','keep me','moonshot','kimi-k2.6',1,0,0,0); PRAGMA user_version=1;`);
    legacy.close();const upgraded=openDatabase(legacyPath);assert.equal(upgraded.recent()[0].content,'keep me');assert.equal(upgraded.recent()[0].interrupted,0);upgraded.close();
    const { openPreferences } = require('../src/main/settings/preferences.ts');
    const preferences=openPreferences(()=>true);assert.equal(preferences.get().keepScreenshots,false);assert.equal(preferences.get().screenWithoutAsking,false);assert.equal(preferences.get().visionModel.id,'kimi-k2.5');let notifications=0;preferences.subscribe(()=>notifications++);
    preferences.update({model:{provider:'google',id:'custom-test'},voiceId:'test-voice',ttsEnabled:true,speed:1.2});
    assert.equal(notifications,1);assert.equal(openPreferences(()=>true).get().model.id,'custom-test');
    assert.ok(preferences.snapshot().models.some(m=>m.id==='custom-test'));
    assert.throws(()=>preferences.update({speed:10}));assert.throws(()=>preferences.update({model:{provider:'unknown',id:'x'}}));
    assert.equal(preferences.get().speed,1.2);
    assert.equal(preferences.get().boardModel,null);preferences.update({boardModel:{provider:'deepseek',id:'deepseek-flash'}});
    assert.equal(openPreferences(()=>true).get().boardModel.id,'deepseek-flash');preferences.update({boardModel:null});
    assert.throws(()=>preferences.update({boardModel:{provider:'unknown',id:'bad'}}));
    // Kite size (K-14) and sound cues (K-13): Standard and off by default, and only known values are kept.
    assert.equal(preferences.get().kiteSize,'standard');assert.equal(preferences.get().earcons,false);
    preferences.update({kiteSize:'extraLarge',earcons:true});assert.equal(preferences.get().kiteSize,'extraLarge');assert.equal(preferences.get().earcons,true);
    assert.throws(()=>preferences.update({kiteSize:'huge'}));assert.throws(()=>preferences.update({earcons:'yes'}));
    // Liveliness and kite color (K-15): Lively and rose by default; only the known values are kept.
    assert.equal(preferences.get().liveliness,'subtle');assert.equal(preferences.get().kitePlacement,'screenEdge');assert.equal(preferences.get().kiteSkin,'rose');
    preferences.update({liveliness:'still',kitePlacement:'invoked',kiteSkin:'teal'});assert.equal(preferences.get().liveliness,'still');assert.equal(preferences.get().kiteSkin,'teal');
    assert.equal(openPreferences(()=>true).get().kitePlacement,'invoked');
    assert.throws(()=>preferences.update({kitePlacement:'anywhere'}));
    assert.throws(()=>preferences.update({liveliness:'wild'}));assert.throws(()=>preferences.update({kiteSkin:'white'}));
    const preferenceFile=path.join(temporary,'preferences.json');
    for(const [legacy,current] of [['calm','subtle'],['lively','playful']]) {
      const saved=JSON.parse(fs.readFileSync(preferenceFile,'utf8'));saved.preferences.liveliness=legacy;delete saved.preferences.kitePlacement;
      fs.writeFileSync(preferenceFile,JSON.stringify(saved));
      const upgraded=openPreferences(()=>true);assert.equal(upgraded.get().liveliness,current);assert.equal(upgraded.get().kitePlacement,'screenEdge');
    }
    const {createKiteTray}=require('../src/main/tray.ts');const tray=createKiteTray(preferences);tray.update();tray.destroy();
    console.log('PASS safeStorage, SQLite migration/metrics/audit/reminders across restart, settings persistence and native tray');
  } catch(error) { console.error(error);process.exitCode=1; }
  finally {
    app.exit(process.exitCode || 0);
  }
});
