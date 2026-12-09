import type { InputBinding } from '@sakkan/shared';

export type KeyBinding = Extract<InputBinding, { type: 'key' }>;
export type MouseBinding = Extract<InputBinding, { type: 'mouse' }>;
export type WheelBinding = Extract<InputBinding, { type: 'wheel' }>;
export type Modifiers = Pick<InputBinding, 'ctrl' | 'shift' | 'alt' | 'meta'>;
export type Gesture = MouseBinding['gesture'];
export type Kind = 'key' | Gesture | 'wheel';
export type Place = 'blank' | 'item' | 'any';
export type Group = '畫面' | '物件' | '留言和選取' | '固定的操作';
export type Platform = 'mac' | 'other';

type Action = {
  group: Group;
  name: string;
  label?: (p: Platform) => string;
  kinds: readonly Kind[];
  place: Place;
  fixed?: true;
  defaults: (platform: Platform) => readonly InputBinding[];
};
export const modifiers: Modifiers = { ctrl: false, shift: false, alt: false, meta: false };
const primary = (platform: Platform) => (platform === 'mac' ? { meta: true } : { ctrl: true });
export function platformOf(platform = globalThis.navigator?.platform ?? ''): Platform {
  return /^mac/i.test(platform) ? 'mac' : 'other';
}
const key = (key: string, mods?: Partial<Modifiers>): KeyBinding => ({ type: 'key', key, ...modifiers, ...mods });
const mouse = (
  button: MouseBinding['button'],
  gesture: Gesture,
  mods?: Partial<Modifiers>,
  hold?: string,
): MouseBinding => ({ type: 'mouse', button, gesture, ...modifiers, ...mods, ...(hold ? { hold } : {}) });
const wheel: WheelBinding = { type: 'wheel', ...modifiers };
const option = { alt: true };
const control = { ctrl: true };
function action(group: Group, name: string, kinds: Kind[], place: Place, defaults: Action['defaults']): Action {
  return { group, name, kinds, place, defaults };
}
const view = (name: string, kinds: Kind[], place: Place, defaults: Action['defaults']) =>
  action('畫面', name, kinds, place, defaults);
const viewKey = (name: string, defaults: Action['defaults']) => view(name, ['key'], 'any', defaults);
const itemKey = (name: string, defaults: Action['defaults']) => action('物件', name, ['key'], 'any', defaults);
const comment = (name: string, kind: Gesture, defaults: Action['defaults']) =>
  action('留言和選取', name, [kind], 'any', defaults);
const fixed = (name: string, kind: Kind, place: Place, binding: InputBinding): Action => ({
  ...action('固定的操作', name, [kind], place, () => [binding]),
  fixed: true,
});
function context(gesture: 'click' | 'drag', platform: Platform, add = false) {
  const mods = add ? primary(platform) : undefined;
  return [
    mouse('right', gesture, mods),
    mouse('left', gesture, { ...mods, ...option }),
    // On Mac a Control-click also acts as a secondary click, including when ⌘ is held to add.
    ...(platform === 'mac' ? [mouse('left', gesture, { ...mods, ...control })] : []),
  ];
}

const pauseSnapLabel = (p: Platform) => `拖的時候按住 ${p === 'mac' ? '⌘' : 'Ctrl'} 暫時不吸附`;

export const actions = {
  panBlank: view('平移畫面（空白處）', ['drag'], 'blank', () => [mouse('left', 'drag')]),
  spacePan: view('平移畫面（任何地方）', ['drag'], 'any', () => [mouse('left', 'drag', undefined, 'Space')]),
  // A trackpad pinch dispatches a wheel with ctrlKey even on macOS.
  wheelZoom: view('縮放（以游標為中心）', ['wheel'], 'any', () => [wheel, { ...wheel, ...control }]),
  scrollVertical: view('上下捲動畫面', ['wheel'], 'any', () => []),
  scrollHorizontal: view('左右捲動畫面', ['wheel'], 'any', () => []),
  zoomIn: viewKey('放大', (p) => [
    key('Equal', primary(p)),
    key('Equal', { ...primary(p), shift: true }),
    key('NumpadAdd', primary(p)),
    key('NumpadAdd', { ...primary(p), shift: true }),
  ]),
  zoomOut: viewKey('縮小', (p) => [key('Minus', primary(p)), key('NumpadSubtract', primary(p))]),
  zoomReset: viewKey('回到 100%', (p) => [key('Digit0', primary(p)), key('Numpad0', primary(p))]),
  toggleGridSnap: viewKey('切換點格吸附', (p) => [key('Quote', primary(p))]),
  threadList: view('叫出對話清單', ['double'], 'blank', () => [mouse('left', 'double')]),
  marquee: action('物件', '同時選好幾個', ['drag'], 'blank', () => [mouse('left', 'drag', { shift: true })]),
  toggleSelection: action('物件', '加進或拿出選取', ['click'], 'item', (p) => [
    mouse('left', 'click', { shift: true }),
    mouse('left', 'click', primary(p)),
  ]),
  createGroup: itemKey('分組', (p) => [key('KeyG', primary(p))]),
  ungroup: itemKey('解散', (p) => [key('KeyG', { ...primary(p), shift: true })]),
  arrangeGroup: itemKey('排整齊', () => []),
  duplicate: itemKey('複製一份', (p) => [key('KeyD', primary(p))]),
  delete: action('物件', '刪除', ['key', 'click'], 'item', () => [
    key('Delete'),
    key('Backspace'),
    mouse('middle', 'click'),
  ]),
  clipboard: itemKey('複製到剪貼簿', (p) => [key('KeyC', primary(p))]),
  download: itemKey('另存', (p) => [key('KeyS', { ...primary(p), shift: true })]),
  reveal: itemKey('在資料夾中顯示', (p) => [
    key('KeyR', p === 'mac' ? { alt: true, meta: true } : { shift: true, alt: true }),
  ]),
  undo: itemKey('復原', (p) => [key('KeyZ', primary(p))]),
  redo: itemKey('重做', (p) => [
    key('KeyZ', { ...primary(p), shift: true }),
    ...(p === 'mac' ? [] : [key('KeyY', primary(p))]),
  ]),
  comment: comment('選取並跟 agent 說話', 'click', (p) => context('click', p)),
  area: comment('畫選區', 'drag', (p) => context('drag', p)),
  addComment: comment('加選', 'click', (p) => context('click', p, true)),
  addArea: comment('加選畫選區', 'drag', (p) => context('drag', p, true)),
  moveItem: fixed('拖物件移動', 'drag', 'item', mouse('left', 'drag')),
  resizeItem: fixed('拉四角縮放', 'drag', 'item', mouse('left', 'drag')),
  pauseSnap: {
    ...fixed(pauseSnapLabel('other'), 'drag', 'item', mouse('left', 'drag', control)),
    label: pauseSnapLabel,
    defaults: (p) => [mouse('left', 'drag', primary(p))],
  } satisfies Action,
  escape: fixed('關閉或取消', 'key', 'any', key('Escape')),
  send: fixed('送出', 'key', 'any', key('Enter')),
  newline: fixed('換行', 'key', 'any', key('Enter', { shift: true })),
  playVideo: fixed('播放影片', 'double', 'item', mouse('left', 'double')),
  openPage: fixed('操作網頁和文件卡', 'double', 'item', mouse('left', 'double')),
} as const;

export type ActionId = keyof typeof actions;
export function actionName(id: ActionId, platform = platformOf()): string {
  const action = actions[id];
  return action.label?.(platform) ?? action.name;
}
export function snapPaused(event: { ctrlKey?: boolean; metaKey?: boolean }, platform = platformOf()) {
  const binding = actions.pauseSnap.defaults(platform)[0];
  return !!((binding.ctrl && event.ctrlKey) || (binding.meta && event.metaKey));
}
export const actionIds = Object.keys(actions) as ActionId[];
export const isActionId = (id: string): id is ActionId => Object.hasOwn(actions, id);
export const bindingKind = (binding: InputBinding): Kind => (binding.type === 'mouse' ? binding.gesture : binding.type);
export const actionPlace = (id: ActionId, kind: Kind): Place => (kind === 'key' ? 'any' : actions[id].place);
export const isPan = (id: ActionId | null) => id === 'spacePan' || id === 'panBlank';
export const isArea = (id: ActionId | null) => id === 'area' || id === 'addArea';
export const isComment = (id: ActionId | null) => id === 'comment' || id === 'addComment' || isArea(id);
export const isAdditive = (id: ActionId | null) => id === 'addComment' || id === 'addArea';
