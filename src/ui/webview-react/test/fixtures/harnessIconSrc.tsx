import { render } from "@testing-library/react";
import { HarnessIcon } from "@components/shared/HarnessIcon";
import type { HarnessId } from "@root/types/DashboardConstants";

/**
 * The image source HarnessIcon draws for a harness. HarnessIcon renders a bare
 * `<img alt="">`, so tests compare icons by this value rather than by role.
 */
export function harnessIconSrc(harness: HarnessId): string | null {
  const { container, unmount } = render(<HarnessIcon harnessId={harness} />);
  const src = container.querySelector("img")?.getAttribute("src") ?? null;
  unmount();
  return src;
}
