import {preflightMemory,startMemoryMonitor} from './memory-guard.js';

// One reservation spans capacity checks, verification and execution. No RPC accepts a path.
export class LocalControl {
  constructor(downloads,runtime,route,{preflight=preflightMemory,monitor=startMemoryMonitor,memoryLevel=()=> 'balanced'}={}) {
    Object.assign(this,{downloads,runtime,route,preflight,monitor,memoryLevel});this.removing=new Set();
  }
  state(){const p=this.pending;if(p)return {status:p.controller.signal.aborted?'stopping':p.phase,id:p.id,...p.name&&{name:p.name}};const s=this.runtime.status();if(this.turn&&s.id!==this.turn.id)return {status:'verifying',id:this.turn.id,...this.turn.name&&{name:this.turn.name}};return this.failure?{...s,error:this.failure}:s;}
  runtimeChanged(s){if(s.status==='stopped'){this.watch?.();this.watch=null;}}
  async open(id,settings){await this.ensureLoaded(id,settings);return this.route(id);}
  async ensureLoaded(id,settings){
    const s=this.runtime.status();if(!this.closed&&!this.pending&&s.status==='running'&&s.id===id){
      if(settings&&s.settings&&Object.keys(settings).some(k=>settings[k]!==s.settings[k]))throw Error('Stop this model before applying different run settings.');return;
    }
    await this.run(id,settings);
  }
  // A single generation slot covers cold verification/start and the entire
  // completion. Reject contending sends (including the same id), never evict a
  // busy server or share one caller's cancellation with another caller.
  async acquireTurn(id,getSettings,callerSignal){
    callerSignal?.throwIfAborted();
    if(this.closed||this.turn||this.pending||this.removing.has(id))throw Error('Local inference is busy. Retry after the active operation finishes.');
    const controller=new AbortController(),signal=callerSignal?AbortSignal.any([callerSignal,controller.signal]):controller.signal;
    const turn={id,controller},release=()=>{if(this.turn===turn)this.turn=null;};this.turn=turn;
    try{
      const initial=this.runtime.status();
      if(initial.status==='running'&&initial.id===id)return release;
      if(!getSettings)throw Error('This local model is no longer loaded.');
      if(!['running','stopped'].includes(initial.status))throw Error('Local inference is busy.');
      const j=(await this.downloads.list()).find(j=>j.id===id&&j.status==='completed');
      if(!j||(j.operations&&!j.operations.includes('chat')))throw Error('This local chat model is no longer available.');
      turn.name=j.name;const settings=await getSettings();signal.throwIfAborted();
      if(initial.status==='running')await this.runtime.stop();
      signal.throwIfAborted();
      await this.run(id,settings,undefined,undefined,undefined,turn,signal);signal.throwIfAborted();return release;
    }catch(e){release();throw e;}
  }
  async run(id,settings,operation,format,mode,owner,callerSignal){
    if(this.turn&&this.turn!==owner)throw Error('A local generation is in progress.');
    if(this.closed)throw Error('Local inference is shutting down.');
    if(this.removing.has(id))throw Error('This model is being removed.');
    if(this.pending||this.runtime.status().status!=='stopped')throw Error('Another local model is loading or running. Stop it first.');
    this.watch?.();this.watch=null;this.failure=null;
    const p={id,controller:new AbortController(),phase:'verifying'},signal=p.controller.signal;
    const cancel=()=>{p.controller.abort(callerSignal.reason);if(this.runtime.status().id===id)void this.runtime.stop().catch(()=>{});};
    this.pending=p;callerSignal?.addEventListener('abort',cancel,{once:true});if(callerSignal?.aborted)cancel();
    p.work=(async()=>{
      let dispose,retained=false;
      try{
        const j=(await this.downloads.list()).find(x=>x.id===id&&x.status==='completed');
        if(!j)throw Error('Unknown or incomplete local model.');p.name=j.name;
        if(format&&(j.format??'gguf')!==format)throw Error(`This operation requires a ${format} model.`);
        const action=!operation?'chat':format==='gguf'?'embed':'transcribe';if(j.operations&&!j.operations.includes(action))throw Error(`This model does not have a compatible ${action} runtime.`);
        const level=await this.memoryLevel();signal.throwIfAborted();
        await this.preflight({format:j.format??'gguf',size:j.size,cacheConfig:j.cacheConfig,job:operation?undefined:j,settings,mode,level},signal);signal.throwIfAborted();
        dispose=this.monitor(error=>{
          if(this.pending!==p&&this.watch!==dispose)return;
          if(this.runtime.status().status==='stopped'&&this.pending!==p){dispose();this.watch=null;return;}
          this.failure=error.message;p.controller.abort(error);
          if(this.runtime.status().id===id)void this.runtime.stop().catch(()=>{});
        },level);
        const lease=await this.downloads.verifiedArtifact(id,signal);
        if(signal.aborted){await lease.close();signal.throwIfAborted();}
        if(operation){p.phase='processing';const value=await operation(lease,signal);signal.throwIfAborted();return value;}
        p.phase='starting';await this.runtime.start(lease,settings,j);signal.throwIfAborted();
        retained=true;this.watch=dispose;
      }catch(e){if(signal.aborted)signal.throwIfAborted();throw e;}
      finally{callerSignal?.removeEventListener('abort',cancel);if(!retained)dispose?.();if(this.pending===p)this.pending=null;}
    })();return p.work;
  }
  async stop(id){if(this.turn?.id===id){this.turn.controller.abort();if(!this.pending&&this.runtime.status().id!==id)return {status:'stopping',id};}if(this.pending){if(this.pending.id!==id)throw Error('Local model selection changed.');this.pending.controller.abort();if(this.runtime.status().id===id)await this.runtime.stop();return {status:'stopping',id};}
    if(this.runtime.status().id!==id)throw Error('This local model is no longer active.');this.watch?.();this.watch=null;await this.runtime.stop();return this.state();}
  async remove(id,kind){const s=this.runtime.status();if(this.turn?.id===id||this.pending?.id===id||(id===s.id&&!['stopped','error','failed'].includes(s.status)))throw Error('Stop this local model before deleting it.');if(this.removing.has(id))throw Error('This model is being removed.');this.removing.add(id);try{return await this.downloads.remove(id,kind);}finally{this.removing.delete(id);}}
  async close(){this.closed=true;this.turn?.controller.abort();this.watch?.();this.watch=null;const p=this.pending;p?.controller.abort();await this.runtime.close();await p?.work.catch(()=>{});}
}
