import { queueSettingsPatch } from './client';
import { useSnapSettings, type SnapSettings } from './snapState';
import { toast } from './workspace';

export async function toggleSnap(field: keyof SnapSettings, notify = false) {
  const { snap } = await queueSettingsPatch(() => ({ snap: { [field]: !useSnapSettings.getState()[field] } }));
  if (notify) toast(`點格吸附：${snap?.grid ? '開' : '關'}`);
  return snap;
}
