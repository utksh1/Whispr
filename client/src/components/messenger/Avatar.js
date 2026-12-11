const TONES = 6;

function toneOf(name) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)) % 9973;
  return hash % TONES;
}

/** Decorative initial badge with a stable per-name hue; the name itself is always rendered as text next to it. */
export function Avatar({ name = "", size = "md" }) {
  const initial = [...name.trim()][0]?.toUpperCase() || "W";
  return <span className={`avatar avatar-${size} avatar-tone-${toneOf(name)}`} aria-hidden="true">{initial}</span>;
}
