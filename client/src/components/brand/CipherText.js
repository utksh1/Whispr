"use client";

import { useEffect, useRef, useState } from "react";

const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const FRAME_MS = 32;

const randomGlyph = () => GLYPHS[Math.floor(Math.random() * GLYPHS.length)];

/**
 * Whispr's signature motion: text resolves out of base64url ciphertext, left to right, as if being opened.
 * Screen readers get the plain text at once; with reduced motion the text simply appears.
 * @param {{ text: string, duration?: number, delay?: number, className?: string }} props
 */
export function CipherText({ text, duration = 900, delay = 0, className = "" }) {
  const [shown, setShown] = useState(text);
  const frame = useRef(0);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
    const chars = [...text];
    let start = 0;
    let last = 0;
    const tick = now => {
      start ||= now;
      if (now - last >= FRAME_MS) {
        last = now;
        const progress = Math.min(1, Math.max(0, (now - start - delay) / duration));
        const settled = Math.floor(progress * chars.length);
        setShown(chars.map((char, index) => (index < settled || char === " " ? char : randomGlyph())).join(""));
        if (progress >= 1) return;
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [text, duration, delay]);

  return <span className={`cipher-text ${className}`}>
    <span className="sr-only">{text}</span>
    <span aria-hidden="true">{shown}</span>
  </span>;
}
