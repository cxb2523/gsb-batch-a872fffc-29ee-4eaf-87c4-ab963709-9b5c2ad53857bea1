import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, vi } from 'vitest';
import { createServer } from '../src/http/app.js';
import { getSession } from '../src/db/agents.js';
import { openDb } from '../src/db/schema.js';
import { AgentFailure } from '../src/agents/adapter.js';
import { adapters } from '../src/agents/registry.js';
import { conversation } from './discussion-fixture.js';
import { host, test } from './fixture.js';
import { dropSessionModel } from './migration-fixture.js';

const choice = { model: 'fixture/fast', effort: 'high' };

test('migrates old sessions and replay events with null model and effort', async ({ f }) => {
  const { id, session } = await conversation(f);
  const path = join(f.works.get(id).dir, 'work.db');
  await f.app.close();
  const old = new DatabaseSync(path);
  try {
    old.exec(`${dropSessionModel} DELETE FROM schema_version WHERE version>=14;`);
  } finally {
    old.close();
  }
  const db = openDb(path);
  try {
    expect(db.prepare('SELECT * FROM sessions WHERE id=?').get(session.id)).toMatchObject({
      model: null,
      effort: null,
    });
    const event = db.prepare("SELECT payload_json FROM events WHERE type='session.updated'").get();
    expect(JSON.parse(String(event?.payload_json))).toMatchObject({ model: null, effort: null });
  } finally {
    db.close();
  }
});

test('creates sessions with a draft model, then patches and clears session model settings', async ({ f }) => {
  const { id, agent, session } = await conversation(f);
  const created = await f.inject({
    method: 'POST',
    url: `/api/works/${id}/agents/${agent.id}/sessions`,
    payload: choice,
  });
  expect(created.statusCode, created.body).toBe(200);
  expect(created.json()).toMatchObject(choice);
  const patch = (payload: object) =>
    f.inject({ method: 'PATCH', url: `/api/works/${id}/sessions/${session.id}/model`, payload });
  expect((await patch(choice)).json()).toMatchObject(choice);
  expect(getSession(f.works.get(id), session.id)).toMatchObject(choice);
  expect((await patch({ model: null, effort: null })).json()).toMatchObject({ model: null, effort: null });
});

test('caches discovery per agent for ten minutes, coalesces misses and returns safe errors', async ({ f }) => {
  const { id, agent } = await conversation(f);
  const other = await f.success('createAgent', { id }, { kind: 'codex', name: 'Other' });
  await f.app.close();
  const catalog = { models: [{ id: choice.model, name: 'Fixture', efforts: ['high'] }] };
  const listModels = vi.fn(async () => catalog);
  const s = await createServer(f.env, {
    adapters: { ...adapters, pi: { ...adapters.pi, listModels }, codex: { ...adapters.codex, listModels } },
  });
  const time = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(time);
  const models = (a = agent.id) =>
    s.app.inject({ url: `/api/works/${id}/agents/${a}/models`, headers: { host, cookie: `sakkan=${f.cookie}` } });
  try {
    const results = await Promise.all([models(), models()]);
    for (const r of results) {
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toEqual(catalog);
    }
    expect(listModels).toHaveBeenCalledTimes(1);
    await models(other.id);
    clock.mockReturnValue(time + 599_999);
    await models();
    expect(listModels).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(time + 600_001);
    expect((await models()).statusCode).toBe(200);
    expect(listModels).toHaveBeenCalledTimes(3);
    clock.mockReturnValue(time + 1_200_002);
    listModels.mockRejectedValueOnce(new AgentFailure('找不到 pi 指令'));
    const error = await models();
    expect(error.statusCode).toBe(503);
    expect(error.json().reason).toBe('找不到 pi 指令');
    expect((await models()).statusCode).toBe(200);
  } finally {
    clock.mockRestore();
    await s.app.close();
  }
});
