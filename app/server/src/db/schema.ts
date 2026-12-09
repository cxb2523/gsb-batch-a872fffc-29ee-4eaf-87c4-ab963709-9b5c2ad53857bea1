import { DatabaseSync } from 'node:sqlite';

import { DEFAULT_BACKGROUND, DEFAULT_SESSION_TITLE } from '@sakkan/shared';

function mergeAgentKinds(db: DatabaseSync) {
  const kept = new Map<string, string>();
  const duplicates = new Map<string, string>();
  for (const row of db.prepare("SELECT id,kind FROM agents WHERE kind<>'external' ORDER BY created_at,id").all()) {
    const kind = String(row.kind),
      id = String(row.id),
      first = kept.get(kind);
    if (first) duplicates.set(id, first);
    else kept.set(kind, id);
  }
  for (const [old, first] of duplicates) {
    // Threads, permission requests and agent messages also inherit this session's agent.
    db.prepare('UPDATE sessions SET agent_id=? WHERE agent_id=?').run(first, old);
    for (const [table, column] of [
      ['items', 'owner'],
      ['items', 'new_by'],
      ['versions', 'created_by'],
      ['image_layers', 'created_by'],
      ['history', 'actor'],
      ['messages', 'author'],
    ]) {
      db.prepare(`UPDATE ${table} SET ${column}=? WHERE ${column}=?`).run(`agent:${first}`, `agent:${old}`);
      const prefix = `subagent:${old}:`;
      db.prepare(`UPDATE ${table} SET ${column}=? || substr(${column},?) WHERE substr(${column},1,?)=?`).run(
        `subagent:${first}:`,
        prefix.length + 1,
        prefix.length,
        prefix,
      );
    }
    db.prepare('DELETE FROM agents WHERE id=?').run(old);
  }
  if (duplicates.size) {
    // Preserve arbitrary user text, URLs and unrelated metadata. Only rewrite actor fields in JSON snapshots.
    for (const [table, column] of [
      ['history', 'forward_json'],
      ['history', 'inverse_json'],
      ['versions', 'gen_meta_json'],
      ['items', 'data_json'],
    ]) {
      const changes = db
        .prepare(
          `SELECT t.id,j.fullkey,j.value FROM ${table} t,json_tree(t.${column}) j WHERE j.key IN ('actor','author','owner','new_by','created_by') AND j.type='text'`,
        )
        .all();
      const update = db.prepare(`UPDATE ${table} SET ${column}=json_set(${column},?,?) WHERE id=?`);
      for (const { id, fullkey, value } of changes) {
        const match = /^(?:agent:([^:]+)|subagent:([^:]+):([\s\S]+))$/.exec(String(value));
        const first = match && duplicates.get(match[1] ?? match[2]);
        if (match && first) update.run(fullkey, match[1] ? `agent:${first}` : `subagent:${first}:${match[3]}`, id);
      }
    }
    db.exec(
      "INSERT INTO events(type,payload_json,created_at) VALUES('snapshot.reset','{}',strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
    );
  }
  if (
    !db
      .prepare('PRAGMA table_info(agents)')
      .all()
      .some((row) => row.name === 'external_connected_at')
  )
    db.exec('ALTER TABLE agents ADD COLUMN external_connected_at TEXT');
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS one_builtin_agent ON agents(kind) WHERE kind<>'external'; CREATE UNIQUE INDEX IF NOT EXISTS one_pending_external ON agents(kind) WHERE kind='external' AND external_connected_at IS NULL",
  );
  db.prepare(
    "UPDATE sessions SET title=? WHERE title='新的 session' AND NOT EXISTS (SELECT 1 FROM threads WHERE session_id=sessions.id)",
  ).run(DEFAULT_SESSION_TITLE);
}

const migrations = [
  `
CREATE TABLE works(id TEXT PRIMARY KEY, title TEXT NOT NULL, folder TEXT NOT NULL, created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL, opened_at TEXT, viewport_json TEXT, archived_at TEXT, rev INTEGER NOT NULL);
CREATE UNIQUE INDEX one_work ON works((1));
CREATE TABLE files(sha TEXT PRIMARY KEY, rel_path TEXT NOT NULL UNIQUE, mime TEXT NOT NULL,
 width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE agents(id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, model TEXT,
 permission TEXT NOT NULL, avatar_blob TEXT, created_at TEXT NOT NULL);
CREATE TABLE sessions(id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents, native_session_id TEXT,
 title TEXT NOT NULL, writer_mode TEXT NOT NULL, lease_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE items(id TEXT PRIMARY KEY, parent_id TEXT REFERENCES items, kind TEXT NOT NULL,
 x REAL NOT NULL,y REAL NOT NULL,w REAL NOT NULL,h REAL NOT NULL,rotation REAL NOT NULL,z TEXT NOT NULL,
 hidden INTEGER NOT NULL,locked INTEGER NOT NULL,owner TEXT NOT NULL,current_version_id TEXT REFERENCES versions,
 data_json TEXT NOT NULL,rev INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,archived_at TEXT);
CREATE TABLE versions(id TEXT PRIMARY KEY,item_id TEXT NOT NULL REFERENCES items,num INTEGER NOT NULL,
 parent_version_id TEXT REFERENCES versions,blob_sha TEXT NOT NULL REFERENCES files,mime TEXT NOT NULL,
 width INTEGER,height INTEGER,source_tool TEXT,gen_meta_json TEXT,created_by TEXT NOT NULL,created_at TEXT NOT NULL,
 UNIQUE(item_id,num));
CREATE TABLE lineage(child_version_id TEXT REFERENCES versions,source_version_id TEXT REFERENCES versions,
 relation TEXT NOT NULL,PRIMARY KEY(child_version_id,source_version_id,relation));
CREATE TABLE image_layers(id TEXT PRIMARY KEY,item_id TEXT NOT NULL REFERENCES items,base_version_id TEXT NOT NULL REFERENCES versions,
 name TEXT NOT NULL,z TEXT NOT NULL,blob_sha TEXT NOT NULL REFERENCES files,opacity REAL NOT NULL,visible INTEGER NOT NULL,
 created_by TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE threads(id TEXT PRIMARY KEY,session_id TEXT NOT NULL UNIQUE REFERENCES sessions,anchor_x REAL NOT NULL,
 anchor_y REAL NOT NULL,unread INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE messages(id TEXT PRIMARY KEY,thread_id TEXT NOT NULL REFERENCES threads,role TEXT NOT NULL,author TEXT,
 text TEXT NOT NULL,status TEXT,created_at TEXT NOT NULL);
CREATE TABLE selections(id TEXT PRIMARY KEY,message_id TEXT NOT NULL REFERENCES messages,kind TEXT NOT NULL,item_id TEXT REFERENCES items,
 version_id TEXT REFERENCES versions,world_rect_json TEXT NOT NULL,norm_rect_json TEXT,screenshot_blob TEXT NOT NULL,image_refs_json TEXT NOT NULL);
CREATE TABLE history(id TEXT PRIMARY KEY,actor TEXT NOT NULL,forward_json TEXT NOT NULL,inverse_json TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,type TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL);
`,
  `ALTER TABLE history ADD COLUMN applied INTEGER NOT NULL DEFAULT 1;
 CREATE INDEX history_cursor ON history(applied);`,
  `ALTER TABLE works ADD COLUMN background_json TEXT NOT NULL DEFAULT '${JSON.stringify(DEFAULT_BACKGROUND)}';
   UPDATE events SET payload_json=json_set(payload_json,'$.background_json',json('${JSON.stringify(DEFAULT_BACKGROUND)}')) WHERE type='work.updated';`,
  `CREATE INDEX messages_by_thread ON messages(thread_id);
   CREATE INDEX selections_by_message ON selections(message_id);
   CREATE INDEX items_by_parent ON items(parent_id);`,
  `CREATE TABLE message_keys(client_key TEXT PRIMARY KEY, message_id TEXT NOT NULL UNIQUE REFERENCES messages);
   ALTER TABLE selections ADD COLUMN item_title TEXT;`,
  `ALTER TABLE items ADD COLUMN new_by TEXT;
   ALTER TABLE items ADD COLUMN new_at TEXT;
   ALTER TABLE history ADD COLUMN summary TEXT NOT NULL DEFAULT '';
   ALTER TABLE history ADD COLUMN item_ids_json TEXT NOT NULL DEFAULT '[]';
   UPDATE history SET item_ids_json=(SELECT json_group_array(id) FROM (
     SELECT json_extract(value,'$.id') id FROM json_each(CASE json_type(forward_json) WHEN 'array' THEN forward_json ELSE json_array(json(forward_json)) END)
     UNION SELECT json_extract(value,'$.id') FROM json_each(CASE json_type(inverse_json) WHEN 'array' THEN inverse_json ELSE json_array(json(inverse_json)) END)
   ) WHERE id IS NOT NULL);`,
  `ALTER TABLE image_layers ADD COLUMN archived_at TEXT;
   CREATE INDEX layers_by_version ON image_layers(base_version_id,z,id) WHERE archived_at IS NULL;`,
  `UPDATE messages SET status='skipped' WHERE role='user' AND status='queued';
   INSERT INTO events(type,payload_json,created_at) SELECT 'snapshot.reset','{}',strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE changes()>0;`,
  `CREATE TABLE IF NOT EXISTS terminal_state(session_id TEXT PRIMARY KEY REFERENCES sessions, deadline INTEGER NOT NULL DEFAULT 0,
   provisional INTEGER NOT NULL DEFAULT 0, heartbeat INTEGER NOT NULL DEFAULT 0, cursor TEXT, message_ids_json TEXT, reply_count INTEGER);`,
  (db: DatabaseSync) => {
    // These columns may already exist on databases created during M5 development.
    const columns = (table: string) =>
      new Set(
        db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((row) => row.name),
      );
    if (!columns('versions').has('poster_sha'))
      db.exec('ALTER TABLE versions ADD COLUMN poster_sha TEXT REFERENCES files');
    if (!columns('versions').has('media_json')) db.exec('ALTER TABLE versions ADD COLUMN media_json TEXT');
    if (!columns('selections').has('context_json')) db.exec('ALTER TABLE selections ADD COLUMN context_json TEXT');
  },
  `ALTER TABLE messages ADD COLUMN claimed_at TEXT;
   UPDATE events SET payload_json=json_set(payload_json,'$.claimed_at',NULL) WHERE type='message.created';
   UPDATE events SET payload_json=json_set(payload_json,'$.working_since',NULL) WHERE type='thread.updated';`,
  `CREATE TABLE permission_requests (
     id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions, kind TEXT NOT NULL, title TEXT NOT NULL,
     detail TEXT NOT NULL, options_json TEXT NOT NULL, default_option TEXT, status TEXT NOT NULL,
     choice TEXT, created_at TEXT NOT NULL, answered_at TEXT
   );
   CREATE INDEX permissions_by_session ON permission_requests(session_id,created_at);
   CREATE INDEX permissions_pending ON permission_requests(session_id) WHERE status='pending';`,
  `ALTER TABLE threads ADD COLUMN anchor_item_id TEXT REFERENCES items;
   ALTER TABLE threads ADD COLUMN anchor_u REAL;
   ALTER TABLE threads ADD COLUMN anchor_v REAL;
   CREATE INDEX threads_by_anchor_item ON threads(anchor_item_id) WHERE anchor_item_id IS NOT NULL;
   UPDATE events SET payload_json=json_set(payload_json,'$.anchor_item_id',NULL,'$.anchor_u',NULL,'$.anchor_v',NULL)
     WHERE type='thread.updated';`,
  `ALTER TABLE sessions ADD COLUMN model TEXT;
   ALTER TABLE sessions ADD COLUMN effort TEXT;
   UPDATE events SET payload_json=json_set(payload_json,'$.model',NULL,'$.effort',NULL) WHERE type='session.updated';`,
  `ALTER TABLE threads ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
   UPDATE events SET payload_json=json_set(payload_json,'$.hidden',json('false')) WHERE type='thread.updated';`,
  (db: DatabaseSync) => {
    const add = (table: 'sessions' | 'terminal_state', name: string, type: string) => {
      if (
        !db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .some((row) => row.name === name)
      )
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    };
    add('sessions', 'fork_pending', 'INTEGER NOT NULL DEFAULT 0');
    add('sessions', 'native_position', 'TEXT');
  },
  `CREATE TABLE IF NOT EXISTS message_anchors(
    message_id TEXT PRIMARY KEY REFERENCES messages(id), anchor_x REAL NOT NULL, anchor_y REAL NOT NULL,
    anchor_item_id TEXT REFERENCES items(id), anchor_u REAL, anchor_v REAL
  );`,
  `CREATE TABLE IF NOT EXISTS message_answers(input_id TEXT NOT NULL REFERENCES messages, reply_id TEXT NOT NULL REFERENCES messages, PRIMARY KEY(input_id,reply_id));
   CREATE TABLE IF NOT EXISTS interrupted_messages(input_id TEXT PRIMARY KEY REFERENCES messages, retry_id TEXT UNIQUE REFERENCES messages);`,
  mergeAgentKinds,
  (db: DatabaseSync) => {
    if (
      !db
        .prepare('PRAGMA table_info(sessions)')
        .all()
        .some((row) => row.name === 'agent_dir')
    )
      db.exec('ALTER TABLE sessions ADD COLUMN agent_dir TEXT');
  },
  `CREATE TABLE IF NOT EXISTS session_handoffs(
    session_id TEXT PRIMARY KEY REFERENCES sessions,
    from_session_id TEXT NOT NULL REFERENCES sessions, from_thread_id TEXT REFERENCES threads,
    from_agent_id TEXT NOT NULL REFERENCES agents, from_agent_name TEXT NOT NULL, from_agent_kind TEXT NOT NULL,
    from_title TEXT NOT NULL, summary TEXT NOT NULL, first_message_id TEXT NOT NULL UNIQUE REFERENCES messages,
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS psd_documents (
    version_id TEXT PRIMARY KEY REFERENCES versions(id), item_id TEXT NOT NULL REFERENCES items(id),
    initial_manifest_json TEXT NOT NULL, manifest_json TEXT NOT NULL, state_json TEXT NOT NULL, updated_at TEXT NOT NULL
  );`,
  (db: DatabaseSync) => {
    if (
      !db
        .prepare('PRAGMA table_info(permission_requests)')
        .all()
        .some((row) => row.name === 'input_json')
    )
      db.exec('ALTER TABLE permission_requests ADD COLUMN input_json TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS versions_by_blob ON versions(blob_sha)');
  },
];

const rollbackActions = new WeakMap<DatabaseSync, (() => void)[]>();
export function onRollback(db: DatabaseSync, cleanup: () => void) {
  rollbackActions.get(db)?.push(cleanup);
}
export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  const cleanup: (() => void)[] = [];
  rollbackActions.set(db, cleanup);
  try {
    const value = run();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    for (const undo of cleanup.reverse()) undo();
    throw error;
  } finally {
    rollbackActions.delete(db);
  }
}

export function openDb(path: string) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA trusted_schema=OFF');
    transaction(db, () => {
      db.exec('CREATE TABLE IF NOT EXISTS schema_version(version INTEGER PRIMARY KEY)');
      const version = Number(db.prepare('SELECT MAX(version) AS n FROM schema_version').get()?.n ?? 0);
      if (version > migrations.length) throw new Error('作品資料庫的版本較新，請更新 Sakkan');
      for (let i = version; i < migrations.length; i++) {
        const migration = migrations[i];
        if (typeof migration === 'string') db.exec(migration);
        else migration(db);
        db.prepare('INSERT INTO schema_version VALUES(?)').run(i + 1);
      }
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
