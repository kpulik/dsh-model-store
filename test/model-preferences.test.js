import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {ModelSettings} from '../model-settings.js';
import {TemporaryChats} from '../temporary-chat.js';
import {LocalControl} from '../local-control.js';
const id='a'.repeat(64),other='b'.repeat(64);
test('settings survive reopen for exactly one ID; invalid settings do not overwrite',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dsh-setting-test-'));try{const m=new ModelSettings(dir);assert.equal(await m.get(id,'mlx'),undefined);await m.save(id,'mlx',{temperature:0});await assert.rejects(m.save(id,'mlx',{threads:4}));assert.equal((await new ModelSettings(dir).get(id,'mlx')).temperature,0);assert.equal(await m.get(other,'mlx'),undefined);await m.reset(id);assert.equal(await m.get(id,'mlx'),undefined);}finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('temporary chats bind to load identity and revoke active requests without routing a session',async()=>{
 let key='first';const r={connection:()=>({apiKey:key})};const t=new TemporaryChats(r,async(_r,_id,_ms,signal)=>new Promise((_,rej)=>signal.addEventListener('abort',()=>rej(signal.reason))));const a=t.open(id),m=[{role:'user',content:'test'}];await assert.rejects(t.turn(other,a.token,m));await assert.rejects(t.turn(id,a.token,[{role:'system',content:'no'}]));const turn=t.turn(id,a.token,m);await assert.rejects(t.turn(id,a.token,m),/progress/);t.end(id,a.token);await assert.rejects(turn,{name:'AbortError'});const b=t.open(id);key='second';await assert.rejects(t.turn(id,b.token,m),/expired/);assert.equal(t.tokens.size,0);
});
test('changed run settings require explicit unload even for same model',async()=>{
 const c=new LocalControl({}, {status:()=>({id,status:'running',settings:{temperature:0}})},()=>assert.fail());await assert.rejects(c.open(id,{temperature:1}),/Stop/);
});
