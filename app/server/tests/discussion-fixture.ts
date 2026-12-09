import { ulid } from 'ulid';
import sharp from 'sharp';
import { rest, type Agent, type RequestOf } from '@sakkan/shared';
import type { TestEnv } from './fixture.js';

export async function conversation(f: TestEnv, kind: Agent['kind'] = 'pi') {
  const { id } = await f.success('createWork', {}, {});
  const agent = await f.success('createAgent', { id }, { kind, name: '畫師' });
  const session = await f.success('createSession', { id, agent_id: agent.id });
  const body: RequestOf<'createMessage'>['body'] = {
    client_key: ulid(),
    session_id: session.id,
    text: '第一則留言',
    selections: [],
    anchor_x: 40,
    anchor_y: -12,
  };
  return { id, agent, session, body };
}
export function png(width: number, height: number, background: string) {
  return sharp({ create: { width, height, channels: 3, background } })
    .png()
    .toBuffer();
}
export async function uploadImage(f: TestEnv, id: string, name: string, color = '#77aaff') {
  const response = await f.upload(id, await png(100, 80, color), name);
  return rest.upload.response.parse(response.json());
}
export async function screenshot() {
  const bytes = await png(12, 8, '#880022');
  return `data:image/png;base64,${bytes.toString('base64')}`;
}
