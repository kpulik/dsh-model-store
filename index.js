import os from 'node:os';
import path from 'node:path';
import * as catalog from './catalog.js';
import { Downloads } from './downloads.js';

const service = 'modelStore', pkg = 'dsh-model-store';
const fields = Object.freeze({ search: ['query'], details: ['repo','context'], state: [], start: ['repo','revision','name'], pause: ['id'], resume: ['id'] });
const writes = new Set(['start','pause','resume']);
const json = { mode: 'src-json' };
const members = Object.entries(fields).map(([name, keys]) => ({ kind:'method', name, signature:`${name}(${keys.join(', ')})` }));
const contribution = {
  package:pkg, face:'host', schemas:[], model:{events:[],objects:[],services:[{key:service,exportName:'ModelStore',tags:[],members,types:[]}]},
  invocations:Object.entries(fields).map(([method, keys]) => ({ service, namespace:service, method, id:`${pkg}#${service}/${method}`, invocation:{kind:'direct'}, result:json,
    parameters:keys.map(name => ({source:'json',name,wire:name,codec:json})) })),
};
function checkId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid download ID.');
}
function machine() {
  const h = catalog.hardware();
  return {...h, label:`${h.cpu} · ${h.unified ? 'unified memory' : 'system RAM'}`};
}
function operations(root, downloads) {
  return {
    search(query = '') { return catalog.search(query); },
    async details(repo, context = 4096) {
      if (!Number.isSafeInteger(context) || context < 1 || context > 2**20) throw Error('Invalid context length.');
      const {repo:id,revision,files,config} = await catalog.details(repo), h = machine();
      return {repo:id,revision,files:files.map(f => ({...f,estimate:catalog.estimate(f,config,h,context)}))};
    },
    async state() { return {jobs:await downloads.list(), root, hardware:machine()}; },
    async start(repo, revision, name) {
      if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision) || typeof name !== 'string' || name.length > 200) throw Error('Invalid artifact selection.');
      const current = await catalog.details(repo);
      if (current.revision !== revision) throw Error('Repository changed. Inspect the new revision before downloading.');
      const file = current.files.find(f => f.name === name);
      if (!file) throw Error('This file is not a downloadable model at the selected revision.');
      return downloads.start({...file,repo:current.repo,revision});
    },
    async pause(id) { checkId(id); return downloads.pause(id); },
    async resume(id) {
      checkId(id);
      const job = (await downloads.list()).find(j => j.id === id);
      if (!job) throw Error('Unknown download.');
      return downloads.start(job);
    },
  };
}

function tool(ctx, ops) {
  const properties = Object.fromEntries(['query','repo','revision','name','id'].map(k => [k,{type:'string'}]));
  return {
    name:'model_store', description:'Search public Hugging Face GGUFs, inspect files and memory estimates, inspect the library, or start/pause/resume a download. For start, pass repo, exact revision and name from details. Mutations require full access or one-time approval.',
    parameters:{type:'object',properties:{action:{type:'string',enum:Object.keys(fields)},...properties,context:{type:'integer',minimum:1,maximum:2**20}},required:['action'],additionalProperties:false},
    output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},
    async execute(args, exec) {
      const action = args?.action;
      if (typeof action !== 'string' || !Object.hasOwn(fields,action) || Object.keys(args).some(k => k !== 'action' && !fields[action].includes(k))) throw Error('Invalid model_store arguments.');
      for (const k of fields[action]) {
        if (k === 'context' || (k === 'query' && args[k] === undefined)) continue;
        if (typeof args[k] !== 'string' || args[k].length > 200 || /[\x00-\x1f\x7f]/.test(args[k])) throw Error(`Invalid ${k}.`);
      }
      if (writes.has(action)) {
        if (!exec.agent?.session) throw Error('Library changes require a calling session.');
        const mode = ctx.sandboxPolicy.resolve({session:exec.agent.session}).mode;
        if (mode !== 'danger-full-access') {
          if (!['read-only','workspace-write'].includes(mode)) throw Error('Cannot resolve session permissions.');
          const approver = ctx.get('approval');
          if (!approver) throw Error('Library changes require approval.');
          const reason = `Allow model_store ${action} outside the workspace for this call only? ${JSON.stringify(Object.fromEntries(fields[action].map(k => [k,args[k]])))}`;
          const result = await approver.request({agent:exec.agent,toolName:'model_store',callId:exec.callId,reason,signal:exec.signal});
          if (result !== 'allowed-once') throw Error('Library change not approved.');
        }
      }
      exec.signal.throwIfAborted();
      return JSON.stringify(await ops[action](...fields[action].map(k => args[k])));
    },
  };
}
export const inject = ['typert','tools','sandboxPolicy'];
export function apply(ctx) {
  const root = path.join(os.homedir(),'.dsh-model-store','models'), downloads = new Downloads(root);
  ctx.effect(() => () => downloads.close(), 'model store downloads');
  const ops = operations(root,downloads);
  // The Cordis tracker rebinds this.ctx to the caller, as with a native Service.
  const remote = {ctx,[Symbol.for('cordis.tracker')]:{property:'ctx',associate:service}};
  for (const method of Object.keys(fields)) remote[method] = function (...args) {
    if (this.ctx.invocation?.peer?.principal?.kind !== 'owner') throw Error('Model Store requires the Host owner.');
    return ops[method](...args);
  };
  Object.defineProperty(remote,'typertRemote',{value:{service:remote,serviceKey:service,namespace:service}});
  ctx.provide(service,remote);
  ctx.typert.register(contribution);
  ctx.tools.register(tool(ctx,ops));
}
