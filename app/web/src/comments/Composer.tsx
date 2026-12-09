import { useLayoutEffect } from 'react';
import { useUiScale } from '../ui/scale';
import { Editor } from '../canvas/Editor';
import { useMediaSession } from '../canvas/media/session';
import type { Drawing } from '../canvas/pen/drawing';
import type { Scene, Tile, View } from '../canvas/geometry';
import { platformOf } from '../input/actions';
import { bindingHint, label } from '../input/match';
import { useInputs } from '../input/store';
import { Panel } from '../ui/components';
import { AgentMenu } from './AgentMenu';
import { ModelPicker } from './ModelPicker';
import { CommentInput } from './Input';
import { PanelHandle, clamp } from './PanelHandle';
import { Floating } from './Floating';
import { sendDraft } from './sendDraft';
import { bounds, deletedMark, owner, screenRect, selectionLabel, type Mark, type Size } from './model';
import { MarkBox } from './SelectionMark';
import { markTags } from './groupMarks';
import { editDraft, useComments } from './state';
function currentMark(mark: Mark, items: Tile[]) {
  const tile = mark.kind === 'element' && items.find((t) => t.id === mark.item_id);
  return tile && tile.kind !== 'stroke' ? { ...mark, world_rect_json: bounds(tile) } : mark;
}
const panelId = (draftId: string) => `composer-${draftId}`;
function useClampDraggedPanel(size: Size, visibleId?: string) {
  const zoom = useUiScale();
  useLayoutEffect(() => {
    const draft = useComments.getState().draft;
    if (!draft?.panel || draft.id !== visibleId) return;
    const el = document.getElementById(panelId(draft.id));
    if (!el) return;
    // Use the laid-out panel (including a wrapped handle), not its animated bounds.
    const x = clamp(draft.panel.x, size.width - el.offsetWidth * zoom),
      y = clamp(draft.panel.y, size.height - el.offsetHeight * zoom);
    if (x !== draft.panel.x || y !== draft.panel.y) editDraft({ panel: { x, y } });
  }, [size.width, size.height, zoom, visibleId]);
}
type ComposerProps = {
  scene: Scene;
  drawing: Drawing;
  view: View;
  size: Size;
  t?: Tile;
};
export function Composer({ scene, drawing: artwork, view, size, t }: ComposerProps) {
  const zoom = useUiScale();
  const draft = useComments((s) => (s.hidden ? null : s.draft)),
    drawing = useComments((s) => s.drawing),
    picking = useComments((s) => s.picking),
    sending = useComments((s) => s.sending);
  useClampDraggedPanel(size, !drawing && !picking ? draft?.id : undefined);
  const sendHint = useInputs((s) => bindingHint('send', s.bindings));
  const addBinding = useInputs((s) => s.bindings.addComment[0] ?? s.bindings.addArea[0]);
  const marks = draft?.marks.map((m) => currentMark(m, scene.items)) ?? [];
  const anchor =
    draft?.frame ?? marks.at(-1)?.world_rect_json ?? (draft ? { ...draft.point, w: 0, h: 0 } : t ? bounds(t) : null);
  const media = useMediaSession();
  const targetAgent = scene.agents?.find((agent) => agent.id === draft?.target.agentId);
  const send = () => sendDraft(marks, artwork, media);
  return (
    <>
      {draft?.outlines.map((frame, i) => {
        const { x, y, w, h } = screenRect(frame, view);
        return (
          <svg key={i} className="original-frame" aria-hidden="true" style={{ left: x, top: y, width: w, height: h }}>
            <rect width="100%" height="100%" />
          </svg>
        );
      })}
      {marks.map((m, i) => (
        <MarkBox
          key={i}
          r={m.world_rect_json}
          n={i + 1}
          view={view}
          mode={m.kind === 'element' && m.item_id === t?.id && t?.kind !== 'stroke' ? 'handles' : m.kind}
        />
      ))}
      {drawing && <MarkBox n={marks.length + 1} r={drawing} view={view} mode="drawing" />}
      {anchor && !drawing && (
        <Floating
          rect={screenRect(anchor, view)}
          size={size}
          at={draft?.release}
          width={picking ? 220 : undefined}
          mode={!draft && t ? 'editor' : 'default'}
        >
          {(home) => (
            <>
              {draft && picking && <AgentMenu scene={scene} target={draft.target} context />}
              {draft && !picking && (
                <Panel
                  id={panelId(draft.id)}
                  className="composer"
                  aria-label="留言框"
                  style={
                    draft.panel
                      ? { left: draft.panel.x / zoom - home.left, top: draft.panel.y / zoom - home.top }
                      : undefined
                  }
                >
                  <PanelHandle move={(panel) => editDraft({ panel })} cancel={() => editDraft({ panel: undefined })}>
                    <AgentMenu scene={scene} target={draft.target} />
                    {draft.target.agentId && (
                      <ModelPicker
                        key={`${draft.workId}:${draft.target.agentId}`}
                        scene={scene}
                        target={{ ...draft.target, agentId: draft.target.agentId }}
                        menuId="composer"
                      />
                    )}
                  </PanelHandle>
                  {marks.length > 0 && (
                    <div className="comment-tags">
                      {markTags(marks).map(({ mark: m, from, label }) => (
                        <span key={from}>
                          {label ??
                            (deletedMark(m, scene.items) ? (
                              <del>#{from} 這張圖已刪除</del>
                            ) : (
                              selectionLabel(
                                from,
                                m.kind,
                                owner(m, artwork.tiles) ?? scene.items.find((t) => t.id === m.item_id),
                              )
                            ))}
                        </span>
                      ))}
                    </div>
                  )}
                  <CommentInput
                    focusKey={draft.point}
                    slashContext={{
                      workId: draft.workId,
                      sessionId: draft.target.sessionId ?? undefined,
                      agentId: targetAgent?.id,
                      agentKind: targetAgent?.kind,
                      agentName: targetAgent?.name,
                    }}
                    value={draft.text}
                    onChange={(text) => editDraft({ text })}
                    onSend={send}
                    disabledReason={!draft.target.agentId ? '沒有選擇 agent' : sending ? '留言正在送出' : undefined}
                    placeholder={marks.length ? '這裡哪裡要改？' : '想跟 agent 說什麼？'}
                    hint={`${sendHint} 送出${addBinding ? `　${label(addBinding, platformOf(), 'compact')} 加選` : ''}`}
                  />
                </Panel>
              )}
              {t && !picking && <Editor key={t.id} scene={scene} t={t} />}
            </>
          )}
        </Floating>
      )}
    </>
  );
}
