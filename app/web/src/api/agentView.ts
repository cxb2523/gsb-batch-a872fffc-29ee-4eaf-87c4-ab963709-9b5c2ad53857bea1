import { create } from 'zustand';
import {
  DEFAULT_DISPLAY_SETTINGS,
  DEFAULT_USER_NAME,
  MAX_AVATAR_BYTES,
  type Actor,
  type Agent,
  type AvatarTarget,
  type RequestOf,
  type ResponseOf,
} from '@sakkan/shared';
import { api, asset, route, send } from './client';
import { setDebugReports } from '../debugReport';

type Mode = ResponseOf<'getSettings'>['new_mark'];
export function actorAgent(actor: Actor | null, agents: Agent[]) {
  if (!actor || actor === 'user') return;
  const id = actor.split(':')[1];
  return agents.find((a) => a.id === id);
}
export function historyTitle(name: string, summary: string) {
  return name + (/[a-z0-9]$/i.test(name) ? ' ' : '') + summary;
}
export const useAgentView = create(() => ({
  mode: null as Mode | null,
  historyRevision: 0,
  conflict: null as { work: string; step: string } | null,
  hiddenWork: null as string | null,
}));
export const SETTINGS_CATEGORIES = ['資料夾', '名稱與頭像', '畫布', '介面大小', '「新」字', '快捷鍵和滑鼠'] as const;
export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number];
export const useSettingsModal = create<{ category: SettingsCategory | null }>(() => ({ category: null }));
export function openSettings(category: SettingsCategory = '資料夾') {
  useSettingsModal.setState({ category });
}
export function closeSettings() {
  useSettingsModal.setState({ category: null });
}
export type DisplaySettings = Pick<
  ResponseOf<'getSettings'>,
  'ui_scale' | 'bubble_scale' | 'agent_cursor' | 'psd_max_mb'
>;
export const useDisplay = create<DisplaySettings>(() => DEFAULT_DISPLAY_SETTINGS);
let displayRevision = 0;
function applyDisplay({ ui_scale, bubble_scale, agent_cursor, psd_max_mb }: ResponseOf<'getSettings'>) {
  useDisplay.setState({ ui_scale, bubble_scale, agent_cursor, psd_max_mb });
}
export async function saveDisplay(patch: Pick<RequestOf<'patchSettings'>['body'], keyof DisplaySettings>) {
  const saved = await api('patchSettings', { body: patch });
  ++displayRevision;
  applyDisplay(saved);
}
type Profile = Pick<ResponseOf<'getSettings'>, 'user_name' | 'avatars'>;
export const useProfile = create<Profile>(() => ({ user_name: DEFAULT_USER_NAME, avatars: {} }));
export function avatarUrl(file?: string) {
  return file ? asset('avatarFile', { file }) : '';
}
function applyProfile({ user_name, avatars }: Profile) {
  useProfile.setState({ user_name, avatars });
}
// Each route returns a complete profile. Respect user action order even when an image takes longer to convert.
let profileWrites: Promise<void> = Promise.resolve();
let profileRevision = 0;
function changeProfile(write: () => Promise<Profile>) {
  const saved = profileWrites.then(async () => {
    const profile = await write();
    ++profileRevision;
    applyProfile(profile);
  });
  profileWrites = saved.catch(() => {});
  return saved;
}
export function saveUserName(user_name: string) {
  return changeProfile(() => api('patchSettings', { body: { user_name } }));
}
export async function uploadAvatar(target: AvatarTarget, file: File) {
  if (!file.size) throw Error('請選擇有內容的圖片');
  if (file.size > MAX_AVATAR_BYTES) throw Error('頭像不能超過 8 MB');
  return changeProfile(async () => {
    if (import.meta.env.VITE_CANVAS_MOCK === '1')
      return api('uploadAvatar', { params: { target }, body: new Uint8Array(await file.arrayBuffer()) });
    const form = new FormData();
    form.set('file', file);
    return send('uploadAvatar', route('uploadAvatar', { target }), { method: 'POST', body: form });
  });
}
export function deleteAvatar(target: AvatarTarget) {
  return changeProfile(() => api('deleteAvatar', { params: { target } }));
}
export async function loadSettings() {
  const revision = displayRevision,
    profileAtRead = profileRevision;
  const settings = await api('getSettings', {});
  if (revision === displayRevision) applyDisplay(settings);
  if (profileAtRead === profileRevision) applyProfile(settings);
  setDebugReports(settings.debug === true);
  if (useAgentView.getState().mode === null) useAgentView.setState({ mode: settings.new_mark });
}
export async function saveMode(new_mark: Mode) {
  const saved = await api('patchSettings', { body: { new_mark } });
  useAgentView.setState({ mode: saved.new_mark });
}
const storageKey = (id: string) => `sakkan.agentNotes.hidden:${id}`;
export function openAgentView(id: string) {
  let hidden = false;
  try {
    hidden = localStorage.getItem(storageKey(id)) === '1';
  } catch {
    /* Storage is optional. */
  }
  useAgentView.setState({ hiddenWork: hidden ? id : null, conflict: null });
}
export function toggleNotes(id: string) {
  let hidden = useAgentView.getState().hiddenWork !== id;
  try {
    localStorage.setItem(storageKey(id), hidden ? '1' : '0');
  } catch {
    hidden = false;
  }
  useAgentView.setState({ hiddenWork: hidden ? id : null });
}
