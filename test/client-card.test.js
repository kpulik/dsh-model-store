import test from 'node:test'
import assert from 'node:assert/strict'

// Capture the factory's pure markup parser, without rendering or accessing a DOM.
let parse
const previous = globalThis.window
try {
  globalThis.window = { __ModuleLoader__: { load: ({factory}) => { parse = factory(() => ({})).parseModelCard } } }
  await import('../client.js')
} finally {
  if (previous === undefined) delete globalThis.window
  else globalThis.window = previous
}
const node = (tag, props, ...children) => ({ tag, props, children })
const parseText = (markdown, images = false) => parse({markdown, repo:'owner/model', revision:'a'.repeat(40)}, images, k=>k, node)
function elements(item) {
  if (Array.isArray(item)) return item.flatMap(elements)
  if (!item || typeof item !== 'object') return []
  return [item, ...elements(item.children)]
}

test('README preserves structure while excluding front matter', () => {
  const {blocks} = parseText('---\ntags: private-test-marker\n---\n# Title\n\n- One\n- Two\n\n```sh\necho example\n```\n\n| a | b |\n| --- | --- |\n| x | y |\n\n[File](config.json)')
  const tags = elements(blocks)
  for (const tag of ['h3','ul','li','pre','code','table','th','td','a']) assert(tags.some(x=>x.tag===tag),tag)
  assert.equal(tags.find(x=>x.tag==='a').props.href,`https://huggingface.co/owner/model/blob/${'a'.repeat(40)}/config.json`)
  assert(!JSON.stringify(blocks).includes('private-test-marker'))
})

test('card content never creates raw HTML or image requests before opt-in', () => {
  const text='<div><a href="https://example.org"><img src="https://github.com/a/b/raw/main/i.png" width="500" onload="example" alt="Diagram"></a></div>\n\n![other](https://unknown.example/a.png)\n\n[bad](javascript:example)\n\n<iframe src="https://example.org"></iframe>'
  assert.equal(parseText(text).imageCount,1)
  assert(!elements(parseText(text).blocks).some(x=>x.tag==='img'))
  const got=elements(parseText(text,true).blocks)
  assert(!got.some(x=>['iframe','script','a'].includes(x.tag)))
  const imgs=got.filter(x=>x.tag==='img')
  assert.equal(imgs.length,1)
  assert.deepEqual(Object.keys(imgs[0].props).sort(),['alt','key','loading','referrerPolicy','src'])
  assert.equal(imgs[0].props.alt,'Diagram')
})
