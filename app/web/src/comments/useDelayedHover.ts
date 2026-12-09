import { useEffect, useRef, useState } from 'react';

export function useDelayedHover(leaveDelay: number) {
  const [hovered, setHovered] = useState(false),
    timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    hovered,
    handlers: {
      onMouseEnter() {
        clearTimeout(timer.current);
        setHovered(true);
      },
      onMouseLeave() {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setHovered(false), leaveDelay);
      },
    },
  };
}
