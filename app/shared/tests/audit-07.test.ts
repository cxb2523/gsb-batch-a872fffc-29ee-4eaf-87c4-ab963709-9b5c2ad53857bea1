import { expect, it } from 'vitest';
import { labelSchema, messageTextSchema, rest } from '../index.js';
import { id, thread } from './fixtures.js';

it('218: names trim, while both REST message bodies preserve Markdown and reject whitespace-only input', () => {
  const text = '    indented\n\n\tlast line  \n';
  expect(messageTextSchema.parse(text)).toBe(text);
  expect(labelSchema.parse('  named  ')).toBe('named');
  expect(labelSchema.safeParse('\n  ').success).toBe(false);
  const create = (text: string) =>
    rest.createMessage.request.safeParse({
      params: { id },
      body: { session_id: id, client_key: id, selections: [], anchor_x: 10, anchor_y: 20, text },
    });
  const reply = (text: string) =>
    rest.agentReply.request.safeParse({ params: { id, thread_id: thread.id }, body: { text, author: '  helper  ' } });
  for (const parse of [create, reply]) {
    expect(parse(text).data?.body.text).toBe(text);
    expect(parse(' \t\n ').success).toBe(false);
  }
  expect(reply(text).data?.body.author).toBe('helper');
});
