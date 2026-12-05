import test from 'node:test';
import assert from 'node:assert/strict';
let parse;const previous=globalThis.window;try{globalThis.window={__ModuleLoader__:{load:({factory})=>{parse=factory(()=>({})).parseModelCard;}}};await import('../client.js');}finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
const repo='Amazon-FMR/Ergo',revision='6c3135eb42c8ef2ae46eb693e1a503f57432ff26';
const run=(markdown,allowed=false)=>parse({repo,revision,markdown},allowed,k=>k,(tag,props,...children)=>({tag,props,children}));
function walk(v){if(Array.isArray(v))return v.flatMap(walk);return v&&typeof v==='object'?[v,...walk(v.children)]:[];}
test('representative Ergo chart and benchmark table preserve labels, emphasis and section span',()=>{
 const text='<p align="center"><img src="assets/benchmarks.png" alt="Benchmarks" width="100%"></p>\n<table>\n<tr><th style="color:red">Benchmark</th><th>Kimi<br>K3.1 Pro</th></tr>\n<tr><td colspan="9">FMR-Bench <span>(internal)</span></td></tr>\n<tr><td>AI SWE</td><td><b>65.4</b></td></tr>\n</table>';
 const preview=run(text),nodes=walk(run(text,true).blocks);assert.equal(preview.imageCount,1);assert(!walk(preview.blocks).some(n=>n.tag==='img'));assert.equal(nodes.find(n=>n.tag==='img').props.src,`https://huggingface.co/${repo}/resolve/${revision}/assets/benchmarks.png`);assert.equal(nodes.filter(n=>n.tag==='tr').length,3);assert(nodes.some(n=>n.tag==='td'&&n.props.colSpan===9));assert(nodes.some(n=>n.tag==='strong'));assert(!JSON.stringify(nodes).includes('color:red'));
});
test('LiquidAI multiline banner resolves at selected commit and decorative inline SVG leaves actionable labels',()=>{
 const r='LiquidAI/LFM3-1.7B',sha='f382538cba9c99c6706a608e91c567c7b530b751',markdown=`<div align="center">\n  <img\n    src="https://huggingface.co/${r}/resolve/main/assets/liquid-ai-banner.webp"\n    alt="Liquid AI"\n    style="width: 100%; height: auto;"\n  />\n<a href="https://console.liquid.ai/dashboard" style="display: inline-flex"><img src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22%3E%3C/svg%3E" alt="" /><strong>API</strong></a>\n</div>`;
 const o=parse({repo:r,revision:sha,markdown},true,x=>x,(tag,props,...children)=>({tag,props,children})),n=walk(o.blocks);assert.equal(n.find(x=>x.tag==='img').props.src,`https://huggingface.co/${r}/resolve/${sha}/assets/liquid-ai-banner.webp`);assert.equal(n.find(x=>x.tag==='a').children[0],'API');assert.doesNotMatch(JSON.stringify(o),/data:image|%3Csvg|width: 100%|<img/);
});
test('older LiquidAI Hub upload banners accept only first-party opaque upload paths',()=>{
 const prefix='https://cdn-uploads.huggingface.co/production/uploads/61b8e2ba285851687028d395/',url=prefix+'2b08LKpev0DNEk6DlnWkY.png';for(const [src,allowed] of [[url,true],[url+'?x=1',false],[url.replace('.co/','.co.evil.example/'),false],[url.replace('.png','.svg'),false]])assert.equal(run(`![](${src})`,true).imageCount,allowed?1:0);
});
test('video never preloads, autoplays or uses a publisher poster, source origin, frame or script',()=>{
 const text='<video autoplay poster="https://tracker.example/i.png">\n<source src="demos/test.webm" type="video/webm">\n</video>\n\n<iframe src="https://tracker.example"></iframe>';
 assert.equal(run(text).imageCount,1);assert(!walk(run(text).blocks).some(n=>n.tag==='video'));const v=walk(run(text,true).blocks).find(n=>n.tag==='video');assert.equal(v.props.preload,'none');assert.equal(v.props.controls,true);assert.equal(v.props.src,`https://huggingface.co/${repo}/resolve/${revision}/demos/test.webm`);assert(!('autoPlay'in v.props||'poster'in v.props));
});
test('canonicalizes only same-repo main assets and known flags, before media opt-in',()=>{
 const base=`https://huggingface.co/${repo}`;for(const [locator,file,markup,tag] of [['blob/main','bench.png?raw=true','!','img'],['resolve/main','demo.mp4?download=true','','video'],['blob/main','demo.webm','','video']]){
 const text=`${markup}[asset](${base}/${locator}/${file})`;assert(!walk(run(text).blocks).some(n=>n.tag===tag));const node=walk(run(text,true).blocks).find(n=>n.tag===tag);assert.equal(node.props.src,`${base}/resolve/${revision}/${file.split('?')[0]}`);}
 for(const url of [`${base}/blob/main/a.png?raw=true&track=x`,'https://huggingface.co/else/repo/blob/main/a.png?raw=true'])assert.equal(run(`![](${url})`,true).imageCount,0);
});
test('foreign media, mutable aliases, dangerous formats, query trackers and traversal do not load',()=>{
 for(const raw of ['https://img.shields.io/badge/a.png','//huggingface.co/elsewhere.png','https://huggingface.co/other/repo/resolve/main/i.png','https://huggingface.co/Amazon-FMR/Ergo/resolve/dev/i.png','../../i.png','assets/%2f..%2fi.png','assets/plot.svg','pixel.png?tracking=1','data:image/png;base64,x','file:///tmp/a.png']){const o=run(`![bad](${raw})\n\n<video src="${raw}"></video>`,true);assert.equal(o.imageCount,0,raw);assert(!walk(o.blocks).some(n=>['img','video'].includes(n.tag)),raw);}
});
test('Qwen3 and DeepSeek-R1 mixed-HTML badges keep their link without fetching the third-party image',()=>{for(const [dest,alt] of [['https://chat.qwen.ai/','Chat'],['https://www.deepseek.com/','Homepage']]){const markdown=`<a href="${dest}" target="_blank" style="margin: 2px;">\n  <img alt="${alt}" src="https://img.shields.io/badge/test" style="display: inline-block; vertical-align: middle;"/>\n</a>`;const n=walk(run(markdown,true).blocks);assert.equal(n.find(e=>e.tag==='a').props.href,dest);assert.equal(n.find(e=>e.tag==='a').children[0],alt);assert(!n.some(e=>e.tag==='img'));}});
test('Qwen3-8B pinned README alert preserves quoted inline code and emphasis without displaying Markdown delimiters',()=>{const n=walk(run('> [!TIP]\n> The `enable_thinking` switch is also available in APIs created by SGLang and vLLM.\n\n<h2 align="center">Usage</h2>').blocks);for(const tag of ['blockquote','strong','code','h4'])assert(n.some(e=>e.tag===tag));assert(!JSON.stringify(n).includes('[!TIP]'));});
