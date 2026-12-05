import fs from 'node:fs/promises';
import path from 'node:path';
import {constants} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {validateRunSettings} from './run-settings.js';
const idRE=/^[a-f0-9]{64}$/;
// One settings record per verified library ID. Reads never create files.
export class ModelSettings {
  constructor(dir){this.dir=dir;}
  file(id){if(!idRE.test(id))throw Error('Invalid model settings ID.');return path.join(this.dir,id+'.json');}
  async get(id,format,job){const file=this.file(id);let handle;try{if(!(await fs.lstat(this.dir)).isDirectory())throw Error('Invalid settings folder.');handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);const s=await handle.stat();if(!s.isFile()||s.size>8192)throw Error('Invalid settings record.');return validateRunSettings(format,JSON.parse(await handle.readFile('utf8')),job);}catch(e){if(e.code==='ENOENT')return undefined;throw e;}finally{await handle?.close();}}
  async save(id,format,values,job){const data=validateRunSettings(format,values,job),dest=this.file(id);await fs.mkdir(this.dir,{recursive:true,mode:0o700});if(!(await fs.lstat(this.dir)).isDirectory())throw Error('Invalid settings folder.');const tmp=dest+'.'+randomUUID();try{await fs.writeFile(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});await fs.rename(tmp,dest);}finally{await fs.unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}return data;}
  async reset(id){try{if(!(await fs.lstat(this.dir)).isDirectory())throw Error('Invalid settings folder.');await fs.unlink(this.file(id));}catch(e){if(e.code!=='ENOENT')throw e;}}
}
