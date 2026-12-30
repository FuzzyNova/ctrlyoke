/** jsdom has no `DataTransfer`, `DragEvent`, or directory entries. */

export interface FakeDropEntry {
  file: File;
  isDirectory?: boolean;
}

export class FakeDataTransfer {
  dropEffect = "none";
  readonly files: File[];
  readonly items: Array<{
    kind: "file" | "string";
    webkitGetAsEntry: () => { isDirectory: boolean } | null;
  }>;
  readonly types: string[];
  private readonly data: Record<string, string>;

  constructor({
    files = [],
    data = {},
  }: {
    files?: FakeDropEntry[];
    data?: Record<string, string>;
  }) {
    this.data = { ...data };
    this.files = files.map(({ file }) => file);
    this.items = [
      ...Object.keys(data).map(() => ({
        kind: "string" as const,
        webkitGetAsEntry: () => null,
      })),
      ...files.map(({ isDirectory = false }) => ({
        kind: "file" as const,
        webkitGetAsEntry: () => ({ isDirectory }),
      })),
    ];
    this.types = [...Object.keys(data), ...(files.length ? ["Files"] : [])];
  }

  getData(type: string): string {
    return this.data[type] ?? "";
  }
}

/** Dispatches a drag event and returns it, to check what was claimed. */
export function dispatchDrag(
  target: Element,
  type: "dragover" | "drop",
  transfer: FakeDataTransfer,
  coords: { x: number; y: number } = { x: 0, y: 0 }
): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: coords.x,
    clientY: coords.y,
  });
  Object.defineProperty(event, "dataTransfer", { value: transfer });
  target.dispatchEvent(event);
  return event;
}

/** A file that reports a size without holding that many bytes. */
export function fakeFile(name: string, size = 1): File {
  const file = new File(["x"], name);
  Object.defineProperty(file, "size", { value: size });
  return file;
}
