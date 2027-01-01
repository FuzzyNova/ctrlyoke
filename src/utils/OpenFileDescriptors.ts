/**
 * The files this process holds open, for a host about to `execve`. Not every
 * descriptor Node.js opens is closed by it: on macOS each `fs.watch` of a file
 * keeps one that the new image would inherit and never close.
 */
import { closeSync, fstatSync, readdirSync } from "fs";

/** Lists a process's own descriptors on Linux and macOS. */
const DESCRIPTOR_DIRECTORY = "/dev/fd";
/** Standard input, output, and error stay with the process. */
const LAST_STANDARD_DESCRIPTOR = 2;

export interface DescriptorOperations {
  list(): number[];
  isFile(descriptor: number): boolean;
  close(descriptor: number): void;
}

const systemDescriptors: DescriptorOperations = {
  list: () => readdirSync(DESCRIPTOR_DIRECTORY).map(Number),
  isFile: (descriptor) => fstatSync(descriptor).isFile(),
  close: (descriptor) => closeSync(descriptor),
};

/**
 * The regular files open beyond standard input, output, and error. Empty where
 * descriptors can't be listed.
 */
export function listOpenFiles(
  operations: DescriptorOperations = systemDescriptors
): number[] {
  let descriptors: number[];
  try {
    descriptors = operations.list();
  } catch {
    return [];
  }
  return descriptors.filter((descriptor) => {
    if (!(descriptor > LAST_STANDARD_DESCRIPTOR)) return false;
    try {
      return operations.isFile(descriptor);
    } catch {
      // Closed since it was listed, as the listing's own descriptor is.
      return false;
    }
  });
}

/**
 * Close every open regular file except `keep`, which holds what the process
 * was started with: a launcher may have passed one on deliberately, such as a
 * held `flock`. Synchronous, and for use only right before `execve`: whoever
 * opened a file does not learn that it is closed.
 */
export function closeOpenFiles(
  keep: ReadonlySet<number>,
  operations: DescriptorOperations = systemDescriptors
): void {
  for (const descriptor of listOpenFiles(operations)) {
    if (keep.has(descriptor)) continue;
    try {
      operations.close(descriptor);
    } catch {
      // Already closed.
    }
  }
}
