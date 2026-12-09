import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { FolderField } from '../src/ui/FolderField';
import { FolderPaths } from '../src/ui/FolderSettings';
import { Setup } from '../src/ui/Setup';

it('uses the shared fields, no default paths and a disabled start button before validation', () => {
  const html = renderToStaticMarkup(
    <Setup info={{ agent_dir: '', works_dir: '', source: 'setup', can_pick: true }} onReady={() => {}} />,
  );
  expect(html).toContain('開始使用 Sakkan 前，請先設定以下兩個資料夾。');
  expect(html.match(/placeholder="尚未設定"/g)).toHaveLength(2);
  expect(html.match(/>瀏覽…</g)).toHaveLength(2);
  expect(html).toMatch(/disabled="">開始使用</);
});
it('omits browsing on systems without a picker but keeps the editable, labelled path', () => {
  const html = renderToStaticMarkup(<FolderField which="works" value="/works" canPick={false} onChange={() => {}} />);
  expect(html).not.toContain('瀏覽');
  expect(html).toContain('所有作品的存放位置。');
  expect(html).toContain('value="/works"');
});
it('mentions --env without stale SAKKAN_ENV when started with --env', () => {
  const html = renderToStaticMarkup(
    <FolderPaths info={{ agent_dir: '/agent', works_dir: '/works', source: 'env', can_pick: false }} />,
  );
  expect(html).toContain('目前以 --env 啟動');
  expect(html).not.toContain('SAKKAN_ENV');
});
