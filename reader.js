// Host-only, explicitly initiated read. No browser, subresource loader, shared
// cookie jar, proxy, or agent tool. Output is untrusted plain text, not markup.
import { Resolver } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { get } from 'node:https';
import { checkServerIdentity } from 'node:tls';

const MAX_BYTES = 512 * 1024, MAX_TEXT = 24000, MAX_URL = 2048;
const denied4 = new BlockList(), denied6 = new BlockList(), global6 = new BlockList();
for (const [ip, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['168.63.129.16',32],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.31.196.0',24],['192.52.193.0',24],['192.88.99.0',24],['192.168.0.0',16],['192.175.48.0',24],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]]) denied4.addSubnet(ip,bits,'ipv4');
global6.addSubnet('2000::',3,'ipv6');
for (const [ip,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['2620:4f:8000::',48],['3fff::',20]]) denied6.addSubnet(ip,bits,'ipv6');
const reservedHost = /(?:^|\.)(?:localhost|local|internal|localdomain|onion|invalid|test|alt|home\.arpa|arpa)$/i;
function target(input, base) {
  if (typeof input !== 'string' || !input || input.length > MAX_URL || /[\s\\\x00-\x1f\x7f]/.test(input)) throw Error('Invalid reader URL');
  let u; try { u = new URL(input,base); } catch { throw Error('Invalid reader URL'); }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || !u.hostname.includes('.') || u.hostname.length>253 || isIP(u.hostname) || reservedHost.test(u.hostname) || u.hostname.split('.').some(s=>!/^([a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/.test(s))) throw Error('Only public HTTPS hostnames on port 443 are allowed');
  u.hash=''; if(u.href.length>MAX_URL)throw Error('Reader URL too long');return u;
}
function publicIPv4(addresses) {
  const local = new Set(Object.values(networkInterfaces()).flat().filter(Boolean).map(n=>n.address));
  if (!addresses.length || addresses.length>128 || addresses.some(ip=>{
    if(local.has(ip)||typeof ip!=='string'||ip.includes('%'))return true;
    switch(isIP(ip)) {case 4:return denied4.check(ip,'ipv4'); case 6:return !global6.check(ip,'ipv6')||denied6.check(ip,'ipv6'); default:return true;}
  })) throw Error('Reader refused nonpublic or invalid DNS answers');
  const ip=addresses.find(ip=>isIP(ip)===4); if(!ip)throw Error('Reader requires a public IPv4 address'); return ip;
}
async function resolveBoth(host,signal) {
  const r=new Resolver({timeout:1800,tries:1}), cancel=()=>r.cancel();
  signal.throwIfAborted();signal.addEventListener('abort',cancel,{once:true});
  const optional=p=>p.catch(e=>{if(e.code==='ENODATA')return [];throw Error('Reader DNS lookup failed');});
  try {return (await Promise.all([optional(r.resolve4(host+'.')),optional(r.resolve6(host+'.'))])).flat();}
  finally {r.cancel();signal.removeEventListener('abort',cancel);}
}
async function connect(u,ip,signal) {
  // Connect by exact address: no second DNS lookup even on redirect/retry.
  // Preserve origin Host, SNI and certificate identity. Never reuse a socket.
  return new Promise((resolve,reject)=>{
    const req=get({hostname:ip,port:443,servername:u.hostname,agent:false,rejectUnauthorized:true,
      checkServerIdentity:(_,cert)=>checkServerIdentity(u.hostname,cert),minVersion:'TLSv1.2',
      path:u.pathname+u.search,signal,maxHeaderSize:16384,headers:{Host:u.hostname,Accept:'text/html, text/plain','Accept-Encoding':'identity'}},resolve);
    req.on('error',()=>reject(Error('Reader connection failed')));
  });
}
const entities = {amp:'&',quot:'"',apos:"'",nbsp:' ',lt:'‹',gt:'›'};
function unescapeText(s){return s.replace(/&(amp|quot|apos|nbsp|lt|gt|#\d{1,7}|#x[\da-f]{1,6});/gi,(_,k)=>{
  k=k.toLowerCase();if(k[0]!=='#')return entities[k];const n=k[1]==='x'?parseInt(k.slice(2),16):Number(k.slice(1));return n>0&&n<=0x10ffff?String.fromCodePoint(n):' ';});}
const plain=s=>s.replace(/[<>]/g,c=>c==='<'?'‹':'›').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim();
const skip = new Set('script style template iframe noscript form svg math object textarea select xmp plaintext'.split(' '));
function extract(html,u) {
  // A bounded text scanner, not an HTML renderer. Unsupported or malformed
  // tags lose content; they can never instantiate a DOM or issue requests.
  const lower=html.replace(/[A-Z]/g,c=>c.toLowerCase());let i=0,title='',inTitle=false,active=null,text='',links=[];const seen=new Set();
  const finishLink=()=>{if(active && !seen.has(active.url) && links.length<24){seen.add(active.url);links.push({url:active.url,label:plain(active.label).slice(0,160)||new URL(active.url).hostname});}active=null;};
  while(i<html.length){const pos=html.indexOf('<',i),end=pos<0?html.length:pos;
    const chunk=plain(unescapeText(html.slice(i,end)));if(chunk){if(inTitle)title=(title+' '+chunk).slice(0,200);if(active)active.label=(active.label+' '+chunk).slice(0,200);if(text.length<MAX_TEXT)text+=(text?' ':'')+chunk.slice(0,MAX_TEXT-text.length);}
    if(pos<0)break;i=pos+1;
    if(html.startsWith('!--',i)){const stop=html.indexOf('-->',i+3);if(stop<0)break;i=stop+3;continue;}
    let quote='',j=i;for(;j<html.length && j-i<4096;j++){const c=html[j];if(quote){if(c===quote)quote='';}else if(c==='"'||c==="'")quote=c;else if(c==='>')break;}
    if(html[j]!=='>')break;const tag=html.slice(i,j),match=/^(\/)?([a-z][a-z0-9:-]*)(?=\s|\/|$)/i.exec(tag);i=j+1;if(!match)continue;
    const name=match[2].toLowerCase(),closing=!!match[1];if(name==='title')inTitle=!closing;
    if(!closing && skip.has(name)){// Conservative: drop the whole remainder when no definite closing tag exists.
      const stop=lower.indexOf('</'+name+'>',i);if(stop<0)break;i=stop+name.length+3;continue;
    }
    if(name==='a'){finishLink();if(!closing && links.length<24){const attrs=tag.slice(match[0].length);const re=/\s+([^\s=\/>'"<]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gy;let a;while((a=re.exec(attrs))){if(a[1].toLowerCase()!=='href')continue;try{const dest=target(unescapeText(a[2]??a[3]??a[4]??''),u);active={url:dest.href,label:''};}catch{/* never navigate unsupported targets */}break;}}}
  }
  finishLink();return {url:u.href,title:plain(title)||u.hostname,text:plain(text).slice(0,MAX_TEXT),links};
}

// Dependency seam for offline regression tests only. Neither the host method
// nor its clients accept route overrides, header overrides or URL credentials.
export function createPageReader({resolve=resolveBoth,request=connect}={}) {
  return async function readPublicPage(input,parentSignal){
    const timeout=AbortSignal.timeout(10000),signal=parentSignal?AbortSignal.any([parentSignal,timeout]):timeout;
    const u=target(input);
    try{
      signal.throwIfAborted();
      const ip=publicIPv4(await resolve(u.hostname,signal));signal.throwIfAborted();const r=await request(u,ip,signal);
      try{if([301,302,303,307,308].includes(r.statusCode)){const dest=target(r.headers.location,u);if(dest.href===u.href)throw Error('Reader redirect loop');return {url:u.href,title:u.hostname,text:'This page redirects. Read the destination separately to continue.',links:[{url:dest.href,label:dest.hostname}]};}
        if(r.statusCode!==200)throw Error('Reader page unavailable');const type=(r.headers['content-type']||'').split(';')[0].trim().toLowerCase();
        if(!['text/html','text/plain'].includes(type)||(r.headers['content-encoding']||'identity').toLowerCase()!=='identity')throw Error('Reader supports uncompressed HTML or plain text only');
        const length=r.headers['content-length'];if(length!==undefined && (!/^\d+$/.test(length)||Number(length)>MAX_BYTES))throw Error('Reader page too large');
        const chunks=[];let count=0;for await(const c of r){signal.throwIfAborted();count+=c.length;if(count>MAX_BYTES)throw Error('Reader page too large');chunks.push(c);}signal.throwIfAborted();
        const body=Buffer.concat(chunks).toString('utf8');return type==='text/html'?extract(body,u):{url:u.href,title:u.hostname,text:plain(body).slice(0,MAX_TEXT),links:[]};
      }finally{r.destroy();}
    }catch(e){if(signal.aborted)throw Error('Reader cancelled or timed out');if(/^Reader |^Only public HTTPS |^Too many reader |^Invalid reader /.test(e.message))throw e;throw Error('Reader could not read this page');}
  };
}
export const readPublicPage=createPageReader();
