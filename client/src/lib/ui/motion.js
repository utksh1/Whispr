"use client";

import { LazyMotion, MotionConfig } from "motion/react";

/**
 * Shared motion presets. CSS handles hover, press and simple state changes (see the --dur-* tokens);
 * Motion handles what CSS cannot: exit animations, shared-layout indicators and list reordering.
 * Every component uses these presets instead of inventing its own timing.
 */
export const SPRING = {
  /** Indicators and small controls: quick to settle, no visible overshoot. */
  snappy: { type: "spring", stiffness: 560, damping: 40, mass: 0.7 },
  /** Panels and cards entering: a little softer. */
  gentle: { type: "spring", stiffness: 300, damping: 32 },
};

const EASE_OUT = [0.22, 1, 0.36, 1];

/** Popovers, menus and the command palette: 150–200 ms, from slightly above. */
export const POPOVER = {
  initial: { opacity: 0, y: -4, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.18, ease: EASE_OUT } },
  exit: { opacity: 0, y: -4, scale: 0.98, transition: { duration: 0.12, ease: EASE_OUT } },
};

/** Inline notices and banners appearing in the flow of a page. */
export const NOTICE = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.24, ease: EASE_OUT } },
  exit: { opacity: 0, transition: { duration: 0.14 } },
};

/** Floating surfaces such as the call panel: rise in on a spring. */
export const RISE = {
  initial: { opacity: 0, y: 16, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1, transition: SPRING.gentle },
  exit: { opacity: 0, y: 12, scale: 0.98, transition: { duration: 0.16, ease: EASE_OUT } },
};

const loadFeatures = () => import("./motion-features").then(module => module.default);

/**
 * Loads Motion's DOM features, including layout animation, after first paint (strict: components must use
 * `m.*`, which keeps the initial bundle small), and honours the operating system's reduced-motion setting.
 */
export function MotionProvider({ children }) {
  return <LazyMotion features={loadFeatures} strict>
    <MotionConfig reducedMotion="user" transition={SPRING.snappy}>{children}</MotionConfig>
  </LazyMotion>;
}
