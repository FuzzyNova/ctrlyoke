import React from "react";
import { usePresence } from "@hooks/usePresence";
import { COLLAPSE_ANIMATION_DURATION_MS as ANIMATION_DURATION_MS } from "@utils/panelAnimation";

/**
 * AnimatedSection — mounts/unmounts children with a slide-down animation.
 *
 * When `visible` changes to `true`, children appear immediately with a
 * slide-down-fade-in animation. When `visible` changes to `false`, the
 * component plays a slide-down-fade-out animation before actually unmounting,
 * giving the user a smooth visual cue.
 */
export const AnimatedSection: React.FC<{
  visible: boolean;
  children: React.ReactNode;
  className?: string;
}> = ({ visible, children, className }) => {
  const { rendered, closing, onAnimationEnd } = usePresence(
    visible,
    ANIMATION_DURATION_MS
  );

  if (!rendered) return null;

  return (
    <div
      className={[
        "grid animate-slide-down-in",
        closing && "animate-slide-down-out",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      onAnimationEnd={onAnimationEnd}
    >
      <div className="overflow-hidden min-h-0">{children}</div>
    </div>
  );
};
