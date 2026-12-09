import { createContext, useContext, useState, type ReactNode } from 'react';
import type { StrokeData } from '@sakkan/shared';
import { token } from '../../ui/components';
import { fontRange } from './textStyle';

type Tool = StrokeData['tool'];
function useSettings(work: string) {
  const key = `sakkan:annotations:${work}`;
  const [show, setShow] = useState(() => {
    try {
      return localStorage.getItem(key) !== 'hidden';
    } catch {
      return true;
    }
  });
  const [tool, setTool] = useState<Tool | null>(null),
    [color, setColor] = useState(() => token('yellow')),
    [width, setWidth] = useState(3),
    [fontSize, setFontSize] = useState(fontRange.initial),
    [background, setBackground] = useState<string | null>(null),
    [customColor, setCustomColor] = useState<string | null>(null),
    [customBackground, setCustomBackground] = useState<string | null>(null);
  function visibility(value: boolean) {
    setShow(value);
    if (!value) setTool(null);
    try {
      localStorage.setItem(key, value ? 'shown' : 'hidden');
    } catch {
      /* Keep the in-memory choice when storage is unavailable. */
    }
  }
  return {
    show,
    visibility,
    tool,
    setTool,
    color,
    setColor,
    width,
    setWidth,
    fontSize,
    setFontSize,
    background,
    setBackground,
    customColor,
    setCustomColor,
    customBackground,
    setCustomBackground,
  };
}
const PenContext = createContext<ReturnType<typeof useSettings> | null>(null);
export function PenProvider({ id, children }: { id: string; children: ReactNode }) {
  return <PenContext.Provider value={useSettings(id)}>{children}</PenContext.Provider>;
}
export function usePen() {
  return useContext(PenContext)!;
}
