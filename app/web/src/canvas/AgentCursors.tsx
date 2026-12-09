import { useEffect, useRef, useState } from 'react';
import { itemToWorld, type Agent } from '@sakkan/shared';
import { avatarUrl, useDisplay, useProfile } from '../api/agentView';
import { screen } from '../comments/model';
import {
  CURSOR_HIDE_MS,
  CURSOR_IDLE_MS,
  clearAgentCursors,
  interpolatedCursorPosition,
  prefersReducedMotion,
  resolveCursorWorld,
  threadWorldAnchor,
  useAgentCursors,
} from './agentCursorStore';
import { defaultCursorPalette, ensureAvatarPalette, useAvatarPalettes } from './agentCursorColors';
import type { Scene, Tile, View } from './geometry';
import './agent-cursors.css';

// Genuine upstream ful1e5/Bibata_Cursor (svg/groups/modern/left_ptr.svg) 256px G2-continuous path
const BIBATA_MODERN_PATH =
  'M201.163 133.54L201.149 133.528L201.134 133.515L91.6855 36.4935C86.5144 31.7659 81.4269 27.9549 76.5421 25.525C71.7671 23.1497 66.0861 21.5569 60.4133 23.1213C54.3118 24.8039 50.4875 29.4674 48.3639 34.759C46.3122 39.8715 45.4999 46.2787 45.4999 53.5383L45.4999 200.431V200.493L45.5008 200.555C45.6218 208.862 50.4279 217.843 55.9963 223.894C58.8934 227.043 62.5163 229.986 66.6704 231.742C70.9172 233.537 76.217 234.254 81.4691 231.884C85.7536 229.951 89.6754 226.055 92.8565 222.651C94.6841 220.695 96.8336 218.252 99.0355 215.749C100.71 213.847 102.414 211.91 104.03 210.126C112.189 201.122 121.346 192.286 132.161 187.407C143.013 182.511 155.809 181.375 167.963 181.146C170.959 181.089 173.85 181.087 176.65 181.085H176.686C179.447 181.083 182.164 181.081 184.662 181.019C189.231 180.906 194.643 180.609 198.777 178.88C208.711 174.723 210.972 163.838 210.753 156.445C210.521 148.596 207.57 139.272 201.163 133.54Z';

function BibataPointer() {
  return (
    <svg className="agent-cursor-svg" width="22" height="22" viewBox="34 12 190 232" fill="none" aria-hidden="true">
      <path d={BIBATA_MODERN_PATH} fill="#14161d" stroke="#ffffff" strokeWidth="15.5" strokeLinejoin="round" />
    </svg>
  );
}

export function AgentCursors({ scene, view, tiles }: { scene: Scene; view: View; tiles?: Map<string, Tile> }) {
  const enabled = useDisplay((s) => s.agent_cursor);
  const cursors = useAgentCursors((s) => s.cursors);
  const avatars = useProfile((s) => s.avatars);
  const sampled = useAvatarPalettes((s) => s.palettes);
  const [now, setNow] = useState(() => performance.now());
  const latest = useRef({ scene, tiles });
  latest.current = { scene, tiles };

  const entries = Object.values(cursors);
  const hasCursors = entries.length > 0;

  useEffect(() => () => clearAgentCursors(), []);

  useEffect(() => {
    if (!enabled) {
      clearAgentCursors();
      return;
    }
    for (const entry of Object.values(useAgentCursors.getState().cursors)) {
      const agent = latest.current.scene.agents.find((a) => a.id === entry.agent_id);
      const url = agent ? avatarUrl(avatars[agent.kind]) : '';
      if (url) ensureAvatarPalette(url);
    }
  }, [enabled, avatars, cursors]);

  useEffect(() => {
    if (!enabled || !hasCursors || prefersReducedMotion()) return;
    let raf = 0;
    const tick = (time: number) => {
      setNow(time);
      const { scene: curScene, tiles: curTiles } = latest.current;
      const state = useAgentCursors.getState();
      let cursorsChanged = false;
      let revealingChanged = false;
      const nextCursors = { ...state.cursors };
      const nextRevealing = { ...state.revealing };
      const activeStrokes = new Set<string>();

      for (const [key, entry] of Object.entries(nextCursors)) {
        if (entry.hidingAt !== undefined) {
          if (time - entry.hidingAt >= CURSOR_HIDE_MS) {
            delete nextCursors[key];
            cursorsChanged = true;
          }
          continue;
        }
        if (entry.drawing) {
          const elapsed = time - entry.drawing.startedAt;
          const per = entry.drawing.durationPerStroke;
          const total = entry.drawing.stroke_ids.length * per;
          if (elapsed >= total) {
            for (const sid of entry.drawing.stroke_ids) {
              if (sid in nextRevealing) {
                delete nextRevealing[sid];
                revealingChanged = true;
              }
            }
            const strokeEnd = resolveCursorWorld(entry, time, curScene, curTiles);
            const finishedNote = entry.drawing.note_id
              ? (curTiles?.get(entry.drawing.note_id) ??
                curScene.items.find((row) => row.id === entry.drawing!.note_id))
              : undefined;
            const noteDest = finishedNote ? itemToWorld(finishedNote, { u: 0.35, v: 0.5 }) : entry.to;
            if (entry.pendingHide) {
              const home = threadWorldAnchor(curScene, entry.thread_id, curTiles) ?? noteDest;
              nextCursors[key] = {
                ...entry,
                from: strokeEnd,
                to: home,
                moveStartedAt: time,
                moveDuration: CURSOR_HIDE_MS,
                hidingAt: time,
                pendingHide: undefined,
                drawing: undefined,
                updatedAt: time,
              };
            } else {
              nextCursors[key] = {
                ...entry,
                from: strokeEnd,
                to: noteDest,
                moveStartedAt: time,
                moveDuration: 220,
                label: entry.drawing.note_id ? '新增備註' : entry.label,
                drawing: undefined,
                updatedAt: time,
              };
            }
            cursorsChanged = true;
          } else {
            entry.drawing.stroke_ids.forEach((sid, idx) => {
              const p = Math.max(0, Math.min(1, (elapsed - idx * per) / per));
              if (p >= 1) {
                if (sid in nextRevealing) {
                  delete nextRevealing[sid];
                  revealingChanged = true;
                }
              } else {
                activeStrokes.add(sid);
                if (Math.abs((nextRevealing[sid] ?? -1) - p) > 0.015) {
                  nextRevealing[sid] = p;
                  revealingChanged = true;
                }
              }
            });
          }
        } else if (time - entry.updatedAt >= CURSOR_IDLE_MS) {
          nextCursors[key] = {
            ...entry,
            from: interpolatedCursorPosition(entry, time),
            moveStartedAt: time,
            moveDuration: CURSOR_HIDE_MS,
            hidingAt: time,
          };
          cursorsChanged = true;
        }
      }

      for (const sid of Object.keys(nextRevealing)) {
        if (!activeStrokes.has(sid)) {
          delete nextRevealing[sid];
          revealingChanged = true;
        }
      }

      if (cursorsChanged || revealingChanged) {
        useAgentCursors.setState({
          ...(cursorsChanged && { cursors: nextCursors }),
          ...(revealingChanged && { revealing: nextRevealing }),
        });
      }
      if (Object.keys(cursorsChanged ? nextCursors : state.cursors).length > 0) {
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [enabled, hasCursors]);

  if (!enabled || !hasCursors || prefersReducedMotion()) return null;

  return (
    <>
      {entries.map((entry) => {
        const agent: Agent | undefined = scene.agents.find((a) => a.id === entry.agent_id);
        if (!agent) return null;
        const customUrl = avatarUrl(avatars[agent.kind]);
        const palette = (customUrl && sampled[customUrl]) || defaultCursorPalette(agent);

        const worldPt = resolveCursorWorld(entry, now, scene, tiles);
        const pt = screen(worldPt, view);
        const born = Math.min(1, (now - entry.moveStartedAt) / 180);
        const hiding = entry.hidingAt !== undefined ? Math.max(0, 1 - (now - entry.hidingAt) / CURSOR_HIDE_MS) : 1;
        const scale = entry.hidingAt !== undefined ? hiding : 0.8 + 0.2 * born;
        const who = entry.author ? `${agent.name} (${entry.author})` : agent.name;
        const text = `${who} · ${entry.label}`;

        return (
          <div
            key={entry.key}
            className="agent-cursor-overlay"
            data-agent-cursor={agent.kind}
            style={{
              opacity: hiding,
              transform: `translate3d(${(pt.x - 4.5).toFixed(1)}px, ${(pt.y - 2.2).toFixed(1)}px, 0) scale(${scale.toFixed(3)})`,
            }}
          >
            <BibataPointer />
            <div
              className="glass agent-cursor-pill"
              style={{ borderColor: `color-mix(in srgb, ${palette.accent} 42%, transparent)` }}
            >
              <span className="agent-cursor-dot-wrap" aria-hidden="true">
                <span
                  className="agent-cursor-dot-halo"
                  style={{ background: `color-mix(in srgb, ${palette.accent} 38%, transparent)` }}
                />
                <span
                  className="agent-cursor-dot-core"
                  style={{ background: palette.stops[0], boxShadow: `0 0 6px ${palette.accent}` }}
                />
              </span>
              <span>{text}</span>
            </div>
          </div>
        );
      })}
    </>
  );
}
