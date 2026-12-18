/** 互动表情事件：谁(from) 往谁(to) 扔了什么 */
export interface ThrowEvent {
  from: number;
  to: number;
  item: string;
}

const listeners = new Set<(e: ThrowEvent) => void>();

export const throwFx = {
  emit(e: ThrowEvent) {
    listeners.forEach((l) => l(e));
  },
  on(l: (e: ThrowEvent) => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};
