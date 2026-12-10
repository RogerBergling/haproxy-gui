import test from 'node:test'
import assert from 'node:assert/strict'

import {
  codeHTML,
  linkLineReferences,
  referencedLineNumbers,
} from '../public/assets/js/pages/ai.js'

test('AI page links config line references without injecting HTML', () => {
  const linked = linkLineReferences('See line 50 and haproxy.cfg:52.')
  assert.match(linked, /data-ai-line="50"/)
  assert.match(linked, /data-ai-line="52"/)
  assert.match(linked, />line 50</)
  assert.match(linked, />haproxy\.cfg:52</)

  const escaped = linkLineReferences('<script>alert(1)</script> line 7')
  assert.doesNotMatch(escaped, /<script>/)
  assert.match(escaped, /&lt;script&gt;/)
  assert.match(escaped, /data-ai-line="7"/)
})

test('AI config panel renders numbered lines and collects referenced lines', () => {
  const html = codeHTML('global\n\nfrontend fe')
  assert.match(html, /data-line="1"/)
  assert.match(html, /data-line="2"/)
  assert.match(html, /data-line="3"/)
  assert.match(html, /ai-code-number">2</)
  assert.match(html, /ai-code-text"> <\/span>/)

  assert.deepEqual([...referencedLineNumbers('line 50, config:52, line 50')], [50, 52])
})
