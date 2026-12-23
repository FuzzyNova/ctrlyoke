import fs from "node:fs";
import path from "node:path";
import type { Plugin, ResolvedConfig } from "vite";

/** A source copied verbatim into the webview build output. */
export interface StaticCopyTarget {
  /** A file, or a directory whose contents are copied recursively. Relative to the Vite root. */
  readonly src: string;
  /** Destination directory, relative to the build `outDir`. */
  readonly dest: string;
  /** Optional predicate for excluding files from a directory target. */
  readonly filter?: (relativePath: string) => boolean;
  /**
   * Wraps a stylesheet in this cascade layer, so the app's own styles beat it.
   * For a vendor sheet loaded by `<link>`, which cannot name a layer itself.
   */
  readonly cssLayer?: string;
}

/** One concrete file to copy, with its forward-slash path inside the output directory. */
export interface StaticCopyFile {
  readonly sourcePath: string;
  readonly outputPath: string;
  readonly cssLayer?: string;
}

// Only the extensions the targets actually serve; anything else falls back to a
// generic binary type, which `fetch()` consumers (the Typo.js dictionaries) accept.
const DEV_SERVER_CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".bcmap": "application/octet-stream",
  ".pfb": "application/octet-stream",
  ".icc": "application/octet-stream",
};
const DEFAULT_CONTENT_TYPE = "application/octet-stream";

function toOutputPath(dest: string, relativePath: string): string {
  return path.posix.join(dest, relativePath.split(path.sep).join("/"));
}

/**
 * Expands copy targets into individual files. A missing source throws, so a
 * renamed asset fails the build instead of silently shipping without it.
 */
export function resolveStaticCopyFiles(
  targets: readonly StaticCopyTarget[],
  root: string
): StaticCopyFile[] {
  return targets.flatMap((target) => {
    const sourcePath = path.resolve(root, target.src);
    if (!fs.statSync(sourcePath).isDirectory()) {
      return [
        {
          sourcePath,
          outputPath: toOutputPath(target.dest, path.basename(sourcePath)),
          ...(target.cssLayer && { cssLayer: target.cssLayer }),
        },
      ];
    }
    return fs
      .readdirSync(sourcePath, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const filePath = path.join(entry.parentPath, entry.name);
        const relativePath = path.relative(sourcePath, filePath);
        return { filePath, relativePath };
      })
      .filter(({ relativePath }) => target.filter?.(relativePath) ?? true)
      .map(({ filePath, relativePath }) => {
        return {
          sourcePath: filePath,
          outputPath: toOutputPath(target.dest, relativePath),
        };
      });
  });
}

/** The bytes to ship for a file: its source, inside `cssLayer` when it has one. */
export function readStaticCopyFile(file: StaticCopyFile): Buffer {
  const content = fs.readFileSync(file.sourcePath);
  return file.cssLayer
    ? Buffer.from(`@layer ${file.cssLayer} {\n${content.toString("utf8")}\n}\n`)
    : content;
}

/**
 * Copies fixed assets (dictionaries, codicons, icons, `typo.js`) next to the
 * bundle on build, and serves them at the same paths from the dev server.
 */
export function staticCopyPlugin(targets: readonly StaticCopyTarget[]): Plugin {
  let config: ResolvedConfig | undefined;
  const resolveFiles = (): StaticCopyFile[] => {
    if (!config) {
      throw new Error("staticCopyPlugin used before Vite resolved its config");
    }
    return resolveStaticCopyFiles(targets, config.root);
  };

  return {
    name: "ctrlyoke:static-copy",

    configResolved(resolved) {
      config = resolved;
    },

    // Lets `vite build --watch` rebuild (and so re-copy) when a source changes.
    buildStart() {
      for (const file of resolveFiles()) {
        this.addWatchFile(file.sourcePath);
      }
    },

    writeBundle(options) {
      const outDir = options.dir;
      if (!outDir) {
        throw new Error("staticCopyPlugin requires a build output directory");
      }
      for (const file of resolveFiles()) {
        const destination = path.join(outDir, file.outputPath);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, readStaticCopyFile(file));
      }
    },

    configureServer(server) {
      const fileByUrl = new Map(
        resolveFiles().map((file) => [`/${file.outputPath}`, file])
      );
      server.middlewares.use((req, res, next) => {
        const pathname = decodeURIComponent((req.url ?? "").split("?")[0]);
        const file = fileByUrl.get(pathname);
        if (!file) {
          next();
          return;
        }
        res.setHeader(
          "Content-Type",
          DEV_SERVER_CONTENT_TYPES[path.extname(file.sourcePath)] ??
            DEFAULT_CONTENT_TYPE
        );
        res.end(readStaticCopyFile(file));
      });
    },
  };
}
