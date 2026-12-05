import path from 'node:path';
import {Downloads} from './downloads.js';
import {SnapshotDownloads} from './snapshot-downloads.js';

// The original GGUF root and receipts remain untouched on upgrade.
export class ModelLibrary {
  constructor(root,options){this.gguf=new Downloads(root,options);this.snapshots=new SnapshotDownloads(path.join(path.dirname(root),'snapshots'),options);}
  async list(){const [a,b]=await Promise.all([this.gguf.list(),this.snapshots.list()]);return [...a.map(j=>({...j,format:'gguf'})),...b];}
  start(file){return (['mlx','safetensors'].includes(file.format)?this.snapshots:this.gguf).start(file);}
  async manager(id){return (await this.snapshots.list()).some(j=>j.id===id)?this.snapshots:this.gguf;}
  async verifiedArtifact(id,signal){return (await this.manager(id)).verifiedArtifact(id,signal);}
  async cancel(id){return (await this.manager(id)).cancel(id);}
  async pause(id){return (await this.manager(id)).pause(id);}
  async remove(id,kind){return (await this.manager(id)).remove(id,kind);}
  async resume(id){const m=await this.manager(id);if(m===this.snapshots)return m.resume(id);const j=(await m.list()).find(j=>j.id===id);if(!j)throw Error('Unknown download.');return m.start(j);}
  async close(){await Promise.all([this.gguf.close(),this.snapshots.close()]);}
}
