import { MAX_SAMPLES } from "./model.js";
import { videoSnapshot, videoKey } from "./video.js";

export class CardSelection {
  constructor() {
    this.selected = new Map();
  }

  get size() {
    return this.selected.size;
  }

  has(item) {
    return this.selected.has(videoKey(item));
  }

  toggle(item) {
    const snapshot = videoSnapshot(item);
    const key = videoKey(snapshot);
    if (this.selected.delete(key)) return false;
    if (this.selected.size >= MAX_SAMPLES) throw new Error(`最多选择 ${MAX_SAMPLES} 条推荐。`);
    this.selected.set(key, { ...snapshot, key });
    return true;
  }

  reconcile(items) {
    const current = new Map(items.map(item => {
      const snapshot = videoSnapshot(item);
      return [videoKey(snapshot), snapshot];
    }));
    const previous = JSON.stringify(this.items());
    for (const key of this.selected.keys()) {
      if (!current.has(key)) this.selected.delete(key);
      else this.selected.set(key, { ...current.get(key), key });
    }
    return previous !== JSON.stringify(this.items());
  }

  items() {
    return [...this.selected.values()].map(item => ({ ...item }));
  }

  clear() {
    this.selected.clear();
  }
}
