import { expect, it } from 'vitest';
import { renderGroupMarkdown, renderNoteMarkdown } from '../src/canvas/markdown';

it.each([
  ['**粗體**', '<strong>粗體</strong>'],
  ['*斜體*', '<em>斜體</em>'],
  ['~~刪掉~~', '<s>刪掉</s>'],
  ['`<x>`', '<code>&lt;x&gt;</code>'],
  ['[參考](https://example.org)', '<span class="note-link">參考</span>'],
  ['- 一\n- 二', '<ul>\n<li>一</li>\n<li>二</li>\n</ul>'],
  ['2. 一\n3. 二', '<ol start="2">\n<li>一</li>\n<li>二</li>\n</ol>'],
  ['> 引用', '<blockquote>\n<p>引用</p>\n</blockquote>'],
  ['```js\nreturn a < b;\n```', '<pre><code class="language-js">return a &lt; b;\n</code></pre>'],
  ['    a < b', '<pre><code>a &lt; b\n</code></pre>'],
  ['# 大\n## 中\n### 小\n###### 最小', '<h1>大</h1>\n<h2>中</h2>\n<h3>小</h3>\n<h6>最小</h6>'],
  ['| A | B |\n| - | - |\n| 1 | 2 |', '<thead>\n<tr>\n<th>A</th>\n<th>B</th>'],
  ['---', '<hr>'],
])('renders supported card Markdown: %s', (source, markup) => {
  expect(renderNoteMarkdown(source)).toContain(markup);
});

it('shows HTML tags and image alt text without loading images or making links interactive', () => {
  const html = renderNoteMarkdown(
    '<b>HTML</b>\n\n![**圖** `alt` & <b>](https://example.org/a.png) [link](https://example.org)',
  );
  expect(html).toContain('&lt;b&gt;HTML&lt;/b&gt;');
  expect(html).toContain('圖 alt &amp; &lt;b&gt;');
  expect(html).toContain('<span class="note-link">link</span>');
  expect(html).not.toMatch(/<(?:b|img|a)[\s>]|https:/);
});

it('renders only the four inline formats for group names and keeps other syntax literal', () => {
  const raw = '# **粗體** _斜體_ ~~刪除~~ `x<y` [參考](https://example.org) ![圖](pic) <i>HTML</i> &amp; > ---';
  expect(renderGroupMarkdown(raw)).toBe(
    '# <strong>粗體</strong> <em>斜體</em> <s>刪除</s> <code>x&lt;y</code> [參考](https://example.org) ![圖](pic) &lt;i&gt;HTML&lt;/i&gt; &amp;amp; &gt; ---',
  );
});
