import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createPageReader } from '../reader.js';

const page='https://example.com/doc', safe='93.184.215.14';
const response=(body,headers={'content-type':'text/html'},statusCode=200)=>Object.assign(Readable.from([Buffer.from(body)]),{headers,statusCode});
function fixture({ips=[safe],body='',headers,statusCode}={}) {
  const resolveCalls=[],requests=[];
  const read=createPageReader({resolve:async h=>{resolveCalls.push(h);return ips;},request:async(u,ip,signal)=>{requests.push([u.href,ip,signal]);return response(body,headers,statusCode);}});
  return {read,resolveCalls,requests};
}
test('source is inert text: no scripts, forms, tags, embedded documents, cookies or automatic link traversal',async()=>{
  const {read,requests,resolveCalls}=fixture({ips:[safe,'2606:4700:4700::1111'],body:`<title>Example &amp; guide</title><base href="https://elsewhere.org/"><script>secret</script><style>hide me</style><form>form secret</form><noscript>no script</noscript><iframe>evil</iframe><!-- concealed --><p>Allowed &lt;inert&gt; &#60; &#x3e;</p><a title='href="https://wrong.example"' href='/doc2?x=1&amp;y=2'>Read <b>more</b></a><a href='/doc2?x=1&amp;y=2'>duplicate</a><a href='javascript:alert(1)'>bad</a><img src='https://tracking.example/x'>`});
  const p=await read(page+'#fragment');assert.equal(p.url,page);assert.equal(p.title,'Example & guide');assert.ok(p.text.includes('Allowed ‹inert›'));assert.doesNotMatch(p.text,/[<>]|secret|hide me|concealed|tracking/);assert.deepEqual(p.links,[{url:'https://example.com/doc2?x=1&y=2',label:'Read more'}]);assert.deepEqual(resolveCalls,['example.com']);assert.equal(requests.length,1);assert.equal(requests[0][1],safe);
});
test('unsupported schemes, ports, hosts, userinfo and overlong inputs are rejected pre-resolution',async()=>{
  const {read,resolveCalls}=fixture();for(const u of ['http://example.com','https://example.com:444/', 'https://user:pass@example.com/','https://localhost','https://a.local','https://a.home.arpa','https://singlelabel','https://[2606:4700:4700::1111]/','https://127.1/','https://2130706433/','https://0x7f000001/','https://example.com./',page+'x'.repeat(2048)])await assert.rejects(read(u));assert.deepEqual(resolveCalls,[]);
});
test('any private/reserved/local/mapped answer blocks the entire resolution; no IPv6 fallback',async()=>{
  for(const ip of ['0.1.1.1','10.0.0.1','100.64.0.1','127.0.0.1','169.254.169.254','168.63.129.16','172.31.2.3','192.168.0.1','192.0.2.1','198.19.2.2','198.51.100.1','203.0.113.1','224.0.0.1','255.255.255.255','::1','::ffff:8.8.8.8','fc00::1','fe80::1','2001:db8::1','2002::1','3fff::1','garbage']){const {read,requests}=fixture({ips:[safe,ip]});await assert.rejects(read(page),/DNS/);assert.equal(requests.length,0);}
  const {read}=fixture({ips:['2606:4700:4700::1111']});await assert.rejects(read(page),/IPv4/);
});
test('redirect is never followed; its destination needs a separate explicit read',async()=>{
  const {read,resolveCalls,requests}=fixture({body:'SECRET',statusCode:302,headers:{location:'https://other.example/path'}});const p=await read(page);assert.equal(requests.length,1);assert.deepEqual(resolveCalls,['example.com']);assert.doesNotMatch(p.text,/SECRET/);assert.deepEqual(p.links,[{url:'https://other.example/path',label:'other.example'}]);
  const bad=fixture({statusCode:301,headers:{location:'http://127.0.0.1/'}});await assert.rejects(bad.read(page));assert.equal(bad.requests.length,1);
});
test('type/encoding/status/advertised size/actual streamed size are enforced without leaking bodies',async()=>{
  for(const spec of [{headers:{'content-type':'application/pdf'}},{headers:{'content-type':'text/plain','content-encoding':'gzip'}},{statusCode:401},{headers:{'content-type':'text/html','content-length':'600000'}},{body:'S'.repeat(512*1024+1)}]){const {read}=fixture({body:'SECRET',...spec});await assert.rejects(read(page),e=>/Reader /.test(e.message)&&!e.message.includes('SECRET'));}
});
test('caps links/text and never returns literal angle brackets for plain text',async()=>{
  const {read}=fixture({body:'<xml>\n'+'x'.repeat(65536),headers:{'content-type':'text/plain; charset=utf-8'}});const p=await read(page);assert.equal(p.text.length,24000);assert.doesNotMatch(p.text,/[<>]/);assert.deepEqual(p.links,[]);
  const many=fixture({body:Array.from({length:50},(_,i)=>`<a href='/${i}'>${i}</a>`).join('')});assert.equal((await many.read(page)).links.length,24);
});
test('cancellation prevents DNS and transport',async()=>{const {read,resolveCalls}=fixture();await assert.rejects(read(page,AbortSignal.abort()),/cancelled/);assert.deepEqual(resolveCalls,[]);});
