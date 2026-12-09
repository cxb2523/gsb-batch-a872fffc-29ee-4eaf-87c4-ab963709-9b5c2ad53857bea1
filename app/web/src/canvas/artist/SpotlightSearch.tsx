import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CornerDownLeft, FileImage, Folder, Layers, MessageCircle, Search, X } from 'lucide-react';
import { bounds, itemToWorld, titleOf, type ThreadSummary } from '@sakkan/shared';
import { run, select, toast, useSpace } from '../../api/workspace';
import { revealThread } from '../../comments/collapse';
import { screen } from '../../comments/model';
import { nextThreadSelection, viewThread } from '../../comments/state';
import type { Scene, Tile } from '../geometry';
import { tileMedia } from '../media/session';
import { groupOf } from '../overlapTree';
import { cachedLayerNames } from '../psd/psdStore';
import { usePanTo } from '../usePanTo';
import { finishTool, startTool, useArtistTools } from './useArtistTools';

type Result = { id: string; title: string; label: string; detail: string; tile?: Tile; thread?: ThreadSummary };
const kinds: Record<string, string> = {
  image: '圖片',
  note: '備註',
  group: '分組',
  video: '影片',
  html: '網頁',
  markdown: '文件',
  psd: 'PSD',
  svg: 'SVG',
  animated: '動圖',
};
function results(scene: Scene): Result[] {
  const out: Result[] = [];
  for (const t of scene.items) {
    if (t.kind === 'stroke') continue;
    const title = titleOf(t),
      kind = t.kind === 'group' || t.kind === 'note' ? t.kind : tileMedia(t),
      label = kinds[kind] ?? kinds[t.kind] ?? '圖卡';
    const detail = [
      groupOf(t)?.name,
      t.kind === 'note' && String(t.data_json.text ?? ''),
      t.parent_id && titleOf(scene.items.find((i) => i.id === t.parent_id) ?? t),
    ]
      .filter(Boolean)
      .join(' · ');
    out.push({ id: t.id, title, label, detail, tile: t });
    if (kind === 'psd' && t.current_version_id)
      cachedLayerNames({ workId: scene.work.id, itemId: t.id, versionId: t.current_version_id }).forEach((name, i) =>
        out.push({ id: `${t.id}:${i}`, title: name, label: 'PSD 圖層', detail: title, tile: t }),
      );
  }
  for (const t of scene.threads) {
    const name = scene.agents.find((a) => a.id === t.agent_id)?.name ?? '對話',
      session = scene.sessions.find((s) => s.id === t.session_id);
    out.push({
      id: t.id,
      title: name,
      label: '對話',
      detail: [session?.title, t.last_message?.text].filter(Boolean).join(' · '),
      thread: t,
    });
  }
  return out;
}
export function SpotlightSearch({ scene }: { scene: Scene }) {
  const opened = useArtistTools((s) => s.tool?.kind === 'search'),
    { pan, cancel } = usePanTo();
  const dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null),
    [query, type] = useState(''),
    [index, choose] = useState(0);
  const all = useMemo(() => (opened ? results(scene) : []), [scene, opened]),
    matches = useMemo(() => {
      const q = query.trim().toLocaleLowerCase();
      return all.filter((r) => `${r.title} ${r.detail} ${r.label}`.toLocaleLowerCase().includes(q));
    }, [query, all]);
  const cursor = Math.min(index, Math.max(0, matches.length - 1));
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.key.toLowerCase() !== 'k' ||
        !(e.ctrlKey || e.metaKey) ||
        e.altKey ||
        e.shiftKey ||
        e.isComposing ||
        e.repeat
      )
        return;
      if (document.querySelector('dialog:modal, [role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      startTool({ kind: 'search' });
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  useLayoutEffect(() => {
    if (!opened) return;
    type('');
    choose(0);
    const d = dialog.current!;
    d.showModal();
    input.current?.focus();
    return () => {
      if (d.open) d.close();
    };
  }, [opened]);
  useLayoutEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor, query]);
  function go(r: Result) {
    finishTool();
    const selected = nextThreadSelection(cancel),
      current = () => selected() && useSpace.getState().scene?.work.id === scene.work.id;
    if (r.tile) {
      const b = bounds(r.tile),
        v = useSpace.getState().view,
        scale = Math.max(
          0.1,
          Math.min(2, (innerWidth * 0.62) / Math.max(1, b.w), (innerHeight * 0.54) / Math.max(1, b.h)),
        );
      select(r.tile.id);
      pan(screen({ x: b.x + b.w / 2, y: b.y + b.h / 2 }, v), () => toast(`已定位：${r.title}`), scale);
    } else if (r.thread) {
      const t = r.thread;
      run(async () => {
        await revealThread(t);
        if (!current()) return;
        const tile = scene.items.find((i) => i.id === t.anchor_item_id),
          anchor =
            tile && t.anchor_u != null && t.anchor_v != null
              ? itemToWorld(tile, { u: t.anchor_u, v: t.anchor_v })
              : { x: t.anchor_x, y: t.anchor_y };
        pan(
          screen(anchor, useSpace.getState().view),
          () => {
            if (current()) {
              select(null);
              viewThread(t.id);
              toast(`已定位：${r.title}`);
            }
          },
          1,
        );
      });
    }
  }
  if (!opened) return null;
  return (
    <dialog
      ref={dialog}
      className="artist-search glass"
      aria-label="搜尋畫布"
      onCancel={(e) => {
        e.preventDefault();
        finishTool();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const b = e.currentTarget.getBoundingClientRect();
          if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) finishTool();
        }
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          finishTool();
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          choose(matches.length ? (cursor + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length : 0);
        }
        if (e.key === 'Enter' && matches[cursor]) {
          e.preventDefault();
          go(matches[cursor]);
        }
      }}
    >
      <header>
        <Search size={18} />
        <input
          ref={input}
          aria-label="搜尋關鍵字"
          aria-controls="artist-results"
          aria-activedescendant={matches.length ? `artist-result-${cursor}` : undefined}
          placeholder="搜尋圖片、分組、備註、對話或 PSD 圖層…"
          value={query}
          onChange={(e) => {
            type(e.target.value);
            choose(0);
          }}
        />
        <button aria-label="關閉搜尋" onClick={finishTool}>
          <X size={16} />
        </button>
      </header>
      <section id="artist-results" role="listbox" aria-label="搜尋結果">
        {matches.length ? (
          matches.map((r, i) => {
            const Icon = r.thread
              ? MessageCircle
              : r.label === 'PSD 圖層'
                ? Layers
                : r.tile?.kind === 'group'
                  ? Folder
                  : FileImage;
            return (
              <button
                type="button"
                key={r.id}
                id={`artist-result-${i}`}
                role="option"
                aria-selected={cursor === i}
                onPointerMove={() => choose(i)}
                onClick={() => go(r)}
              >
                <Icon size={17} />
                <span>
                  <b>{r.title}</b>
                  {r.detail && <small>{r.detail}</small>}
                </span>
                <em>{r.label}</em>
              </button>
            );
          })
        ) : (
          <p>沒有符合的搜尋結果</p>
        )}
      </section>
      <footer>
        <span>{matches.length} 個結果</span>
        <span>
          <ArrowUp size={12} />
          <ArrowDown size={12} />
          選擇　
          <CornerDownLeft size={12} />
          定位
        </span>
      </footer>
    </dialog>
  );
}
