import * as fs from 'node:fs/promises';
import {constants as C} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ModelLibrary} from './model-library.js';
const missing=e=>{if(e.code!=='ENOENT')throw e;return null;};
const identity=s=>`${s.dev}:${s.ino}:${s.birthtimeNs}`;
const safeText=p=>typeof p==='string'&&p.length>0&&p.length<=2048&&path.isAbsolute(p)&&p===path.resolve(p)&&p!==path.parse(p).root&&!/[\x00-\x1f\x7f]/.test(p);
async function dir(p){if(await fs.realpath(p)!==p)throw Error('Symlinked download locations are not supported');const s=await fs.lstat(p,{bigint:true});if(!s.isDirectory())throw Error('Expected an existing host directory');return s;}
function overlaps(a,b){return a===b||a.startsWith(b+path.sep)||b.startsWith(a+path.sep);}
export class StorageLibrary{
  constructor(defaultRoot,make=(root,opts)=>new ModelLibrary(root,opts)){this.root=defaultRoot;this.base=path.dirname(defaultRoot);this.file=path.join(this.base,'download-locations.json');this.make=make;this.managers=new Map();this.queue=Promise.resolve();}
  async config(){const base=await fs.lstat(this.base).catch(missing);if(!base)return {active:'',entries:[]};await dir(this.base);const fd=await fs.open(this.file,C.O_RDONLY|(C.O_NOFOLLOW||0)|(C.O_NONBLOCK||0)).catch(missing);if(!fd)return {active:'',entries:[]};try{const st=await fd.stat();if(!st.isFile()||st.nlink!==1||st.size>128*1024)throw Error('Unsafe download location settings');const c=JSON.parse(await fd.readFile('utf8'));if(!Array.isArray(c.entries)||c.entries.length>32||!c.entries.every(e=>safeText(e.directory)&&!overlaps(this.base,path.join(e.directory,'dsh-model-store'))&&typeof e.identity==='string'&&/^\d+:\d+:\d+$/.test(e.identity))||new Set(c.entries.map(e=>e.directory)).size!==c.entries.length||!(c.active===''||c.entries.some(e=>e.directory===c.active)))throw Error('Invalid download location settings');return c;}finally{await fd.close();}}
  serial(fn){const p=this.queue.then(fn);this.queue=p.catch(()=>{});return p;}
  select(directory){return this.serial(async()=>{if(directory!==''&&!safeText(directory))throw Error('Enter an existing absolute host directory (without symlinks or ..)');await fs.mkdir(this.base,{recursive:true,mode:0o700});await dir(this.base);
    const lock=this.file+'.lock',marker=await fs.open(lock,'wx',0o600).catch(e=>{if(e.code==='EEXIST')throw Error('Download locations are locked. If no Host is changing them, inspect '+lock);throw e;});const lockId=identity(await marker.stat({bigint:true}));
    try{const c=await this.config();if(directory===this.base)directory='';if(directory){const folder=path.join(directory,'dsh-model-store');if(overlaps(folder,this.base)||c.entries.some(e=>e.directory!==directory&&overlaps(path.join(e.directory,'dsh-model-store'),folder)))throw Error('Nested library locations are not supported');await dir(directory);let e=c.entries.find(x=>x.directory===directory);if(!e){if(c.entries.length>=32)throw Error('Too many download locations');await fs.mkdir(folder,{mode:0o700}).catch(err=>{if(err.code==='EEXIST')throw Error('Refusing to adopt an existing dsh-model-store folder');throw err;});for(const name of ['models','snapshots'])await fs.mkdir(path.join(folder,name),{mode:0o700});e={directory,identity:identity(await dir(folder))};c.entries.push(e);}else if(identity(await dir(folder))!==e.identity)throw Error('Download location was replaced');await fs.access(folder,C.W_OK|C.X_OK);}
      c.active=directory;const temp=this.file+'.'+randomUUID()+'.tmp';await fs.writeFile(temp,JSON.stringify(c),{flag:'wx',mode:0o600});await fs.rename(temp,this.file);
    }finally{await marker.close();const current=await fs.lstat(lock,{bigint:true}).catch(missing);if(current&&identity(current)===lockId)await fs.unlink(lock);}return this.location();});}
  async roots(strict=false){let c,warning;try{c=await this.config();}catch(e){if(strict)throw e;warning='Could not read download location settings: '+e.message;c={active:'',entries:[]};}
    let defaultAvailable=true;try{if(await fs.lstat(this.base).catch(missing))await dir(this.base);}catch{defaultAvailable=false;}const rows=[{directory:this.base,root:this.root,available:defaultAvailable,isDefault:true}];for(const e of c.entries){const folder=path.join(e.directory,'dsh-model-store');let available=false;try{available=identity(await dir(folder))===e.identity;}catch{}rows.push({directory:e.directory,root:path.join(folder,'models'),available});}return {active:rows.find(r=>r.directory===(c.active||this.base)),rows,warning};}
  async location(){const {active,rows,warning}=await this.roots();return {directory:active.directory,root:active.root,defaultDirectory:this.base,locations:rows,...(warning&&{warning})};}
  manager(root){if(!this.managers.has(root))this.managers.set(root,this.make(root,root===this.root?undefined:{guardRoot:async target=>{const {rows}=await this.roots(true);if(!rows.some(r=>r.root===root&&r.available))throw Error('External library unavailable');await dir(target);}}));return this.managers.get(root);}
  async all(strict=false){const {active,rows}=await this.roots(strict);const groups=await Promise.all(rows.filter(r=>r.available).map(async r=>({r,m:this.manager(r.root),jobs:await this.manager(r.root).list()})));return {active,groups,unavailable:rows.some(r=>!r.available)};}
  async list(){const {groups}=await this.all();return groups.flatMap(({r,jobs})=>jobs.map(j=>({...j,libraryDirectory:r.directory})));}
  start(file){return this.serial(async()=>{const {active,groups,unavailable}=await this.all(true);const known=groups.filter(g=>g.jobs.some(j=>j.repo===file.repo&&j.revision===file.revision&&j.name===file.name&&(j.format??'gguf')===(file.format??'gguf')));if(known.length>1)throw Error('Duplicate model across download locations');if(known.length)return known[0].m.start(file);if(unavailable)throw Error('A historical download location is unavailable. Reconnect it before starting new downloads to avoid duplicate models.');return this.manager(active.root).start(file);});}
  async byId(id){const {groups}=await this.all(true);const matches=groups.filter(g=>g.jobs.some(j=>j.id===id));if(matches.length!==1)throw Error(matches.length?'Ambiguous model across locations':'Unknown model or download location unavailable');return matches[0].m;}
  async verifiedArtifact(id,s){return (await this.byId(id)).verifiedArtifact(id,s);}
  async cancel(id){return (await this.byId(id)).cancel(id);}
  async pause(id){return (await this.byId(id)).pause(id);}
  async remove(id,k){return (await this.byId(id)).remove(id,k);}
  async resume(id){return (await this.byId(id)).resume(id);}
  async close(){await this.queue;await Promise.all([...this.managers.values()].map(m=>m.close()));}
}
