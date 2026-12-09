import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { noteLimits } from '@sakkan/shared';
import { actorAgent } from '../api/agentView';
import { run } from '../api/workspace';
import { NumberField } from '../ui/NumberField';
import { update } from './actions';
import type { Scene, Tile } from './geometry';
import { noteFontSize } from './noteLayout';

export const NOTE_FONT_PRESETS = [10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 64, 72, 96, 128] as const;

type Preview = { id: string; size: number };
export const useNotePreview = create(() => ({ draft: null as Preview | null }));
const clear = (draft: Preview) => {
  if (useNotePreview.getState().draft === draft) useNotePreview.setState({ draft: null });
};

export function NoteFontField({ scene, t }: { scene: Scene; t: Tile }) {
  const size = noteFontSize(t, !!actorAgent(t.owner, scene.agents));
  const draft = useNotePreview((s) => (s.draft?.id === t.id ? s.draft : null));
  const activePreview = useRef<Preview | null>(null);

  useEffect(
    () => () => {
      if (activePreview.current) clear(activePreview.current);
    },
    [],
  );

  const preview = (next: number | null) => {
    if (next === null) {
      if (activePreview.current) {
        clear(activePreview.current);
        activePreview.current = null;
      }
      return;
    }
    const nextDraft = { id: t.id, size: next };
    activePreview.current = nextDraft;
    useNotePreview.setState({ draft: nextDraft });
  };

  const commit = (next: number) => {
    if (next === size) {
      preview(null);
      return;
    }
    const pending = { id: t.id, size: next };
    activePreview.current = pending;
    useNotePreview.setState({ draft: pending });
    run(async () => {
      try {
        await update(scene, t, { data_json: { ...t.data_json, font_size: next } });
      } finally {
        clear(pending);
        if (activePreview.current === pending) activePreview.current = null;
      }
    });
  };

  return (
    <div className="editor-field-row">
      <span className="editor-field-label">字級</span>
      <NumberField
        label="字級"
        value={draft?.size ?? size}
        min={noteLimits.minFont}
        max={noteLimits.maxFont}
        unit="px"
        presets={NOTE_FONT_PRESETS}
        disabled={t.locked}
        onCommit={commit}
        onPreview={preview}
      />
    </div>
  );
}
