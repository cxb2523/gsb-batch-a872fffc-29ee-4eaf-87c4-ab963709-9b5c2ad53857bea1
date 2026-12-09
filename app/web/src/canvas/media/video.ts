export class PlaybackLimit {
  private queue: Array<() => void> = [];
  start(pause: () => void, limit = 2) {
    const index = this.queue.indexOf(pause);
    if (index >= 0) this.queue.splice(index, 1);
    if (this.queue.length >= limit) this.queue.shift()?.();
    this.queue.push(pause);
  }
  stop(pause: () => void) {
    this.queue = this.queue.filter((entry) => entry !== pause);
  }
}
export function videoFrames(video: HTMLVideoElement, paint: (time: number) => void) {
  let cancel: (() => void) | undefined;
  function next() {
    if (video.paused) return;
    if (video.requestVideoFrameCallback) {
      const callback = video.requestVideoFrameCallback((_, frame) => {
        paint(frame.mediaTime);
        next();
      });
      cancel = () => video.cancelVideoFrameCallback(callback);
    } else {
      const frame = requestAnimationFrame(() => {
        paint(video.currentTime);
        next();
      });
      cancel = () => cancelAnimationFrame(frame);
    }
  }
  next();
  return () => cancel?.();
}
export const posterTime = (duration: number | null) => Math.min(1, (duration ?? 0) * 0.1);
export function videoFrame(video: HTMLVideoElement, time = video.currentTime) {
  return { image: video, context: { time_sec: time } };
}
