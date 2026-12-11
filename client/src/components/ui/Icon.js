/**
 * Whispr's icon set: one 24-unit grid, 1.75 stroke, round caps, so every glyph shares a weight.
 * Icons are decorative unless given a `title`; buttons that show only an icon carry their own aria-label.
 */
const PATHS = {
  alert: <><path d="M12 4 2.8 19.5h18.4Z" /><path d="M12 10v4.2M12 17h.01" /></>,
  archive: <><rect x="3" y="4" width="18" height="5" rx="1.5" /><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4" /></>,
  arrow_left: <path d="M19 12H5M11 18l-6-6 6-6" />,
  arrow_right: <path d="M5 12h14M13 6l6 6-6 6" />,
  arrow_up_right: <path d="M7 17 17 7M8 7h9v9" />,
  bell: <><path d="M18 15.5H6l1.3-1.6V10a4.7 4.7 0 0 1 9.4 0v3.9Z" /><path d="M10 19a2 2 0 0 0 4 0" /></>,
  chat: <path d="M5 6.5A3.5 3.5 0 0 1 8.5 3h7A3.5 3.5 0 0 1 19 6.5v5a3.5 3.5 0 0 1-3.5 3.5H11l-5 4v-4.2A3.5 3.5 0 0 1 5 12.5Z" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  check_double: <path d="m2.5 12.5 4.2 4.2 9-9.2M11.5 16.2l.5.5 9-9.2" />,
  chevron_right: <path d="m9 6 6 6-6 6" />,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  command: <path d="M9 9V6.5A2.5 2.5 0 1 0 6.5 9H9Zm0 0h6m-6 0v6m6-6V6.5A2.5 2.5 0 1 1 17.5 9H15Zm0 0v6m0 0h-6m6 0v2.5a2.5 2.5 0 1 0 2.5-2.5H15Zm-6 0v2.5A2.5 2.5 0 1 1 6.5 15H9Z" />,
  copy: <><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5" /><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5" /></>,
  devices: <><rect x="3" y="5" width="13" height="10" rx="2" /><rect x="14.5" y="9.5" width="6.5" height="10" rx="1.8" /><path d="M7 19h5M9.5 15v4" /></>,
  download: <path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" />,
  github: <path d="M9 19.5c-4 1.2-4-2-5.6-2.5M14.6 21.5v-3.4a3 3 0 0 0-.8-2.3c2.7-.3 5.6-1.3 5.6-6a4.6 4.6 0 0 0-1.3-3.2 4.3 4.3 0 0 0-.1-3.2s-1-.3-3.4 1.3a11.6 11.6 0 0 0-6 0C6.2 3.1 5.2 3.4 5.2 3.4a4.3 4.3 0 0 0-.1 3.2 4.6 4.6 0 0 0-1.3 3.2c0 4.7 2.9 5.7 5.6 6a3 3 0 0 0-.8 2.3v3.4" />,
  help: <><circle cx="12" cy="12" r="8.5" /><path d="M9.7 9.3a2.4 2.4 0 0 1 4.6 1c0 1.9-2.3 2.1-2.3 3.9M12 17h.01" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="M10.9 12.1 20 3M16.5 6.5l2.5 2.5M14 9l2 2" /></>,
  lock: <><rect x="4.5" y="10.5" width="15" height="10" rx="2.5" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2" /></>,
  logout: <path d="M10 5H6.5A2.5 2.5 0 0 0 4 7.5v9A2.5 2.5 0 0 0 6.5 19H10M14.5 8l4 4-4 4M18.5 12H9" />,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></>,
  mic_off: <><path d="M15 9.5V6a3 3 0 0 0-5.8-1M9 9v2a3 3 0 0 0 4.6 2.5M5.5 11a6.5 6.5 0 0 0 10.9 4.8M18.5 11c0 .7-.1 1.4-.3 2M12 17.5V21" /><path d="m4 4 16 16" /></>,
  monitor: <><rect x="3" y="4" width="18" height="12.5" rx="2" /><path d="M8.5 20h7M12 16.5V20" /></>,
  moon: <path d="M19.5 14.2A7.8 7.8 0 0 1 9.8 4.5a7.8 7.8 0 1 0 9.7 9.7Z" />,
  more: <><circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none" /></>,
  paperclip: <path d="m20 11.5-7.8 7.8a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" />,
  pen: <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16Z M13.5 6.5l4 4" />,
  person: <><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" /></>,
  phone: <path d="M5 4h3.5l1.8 4.5-2.3 1.4a11 11 0 0 0 6.1 6.1l1.4-2.3 4.5 1.8V19a1.8 1.8 0 0 1-1.8 1.8A15.8 15.8 0 0 1 3.2 5.8 1.8 1.8 0 0 1 5 4Z" />,
  phone_off: <><path d="M10.6 13.4a11 11 0 0 1-2.6-3.5l2.3-1.4L8.5 4H5a1.8 1.8 0 0 0-1.8 1.8 15.8 15.8 0 0 0 4.6 10.4M13.4 16.1a11 11 0 0 0 .7.5l1.4-2.3 4.5 1.8V19a1.8 1.8 0 0 1-1.8 1.8 15.7 15.7 0 0 1-7.4-2.3" /><path d="m3 3 18 18" /></>,
  refresh: <><path d="M20 12a8 8 0 0 1-13.6 5.7M4 12a8 8 0 0 1 13.6-5.7" /><path d="M17.6 2.8v3.5h-3.5M6.4 21.2v-3.5h3.5" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  send: <path d="M4.5 12 3 4.5l18 7.5-18 7.5L4.5 12Zm0 0H11" />,
  server: <><rect x="3.5" y="4" width="17" height="7" rx="2" /><rect x="3.5" y="13" width="17" height="7" rx="2" /><path d="M7.5 7.5h.01M7.5 16.5h.01" /></>,
  settings: <><circle cx="12" cy="12" r="3.2" /><path d="m19 13.5 1.2 1.1-2 3.4-1.6-.5a7.5 7.5 0 0 1-1.7 1l-.3 1.7h-4l-.3-1.7a7.5 7.5 0 0 1-1.7-1L7 18l-2-3.4 1.2-1.1a7.3 7.3 0 0 1 0-2L5 10.4 7 7l1.6.5a7.5 7.5 0 0 1 1.7-1l.3-1.7h4l.3 1.7a7.5 7.5 0 0 1 1.7 1L18.2 7l2 3.4-1.2 1.1a7.3 7.3 0 0 1 0 2Z" /></>,
  shield: <><path d="M12 3 5 6v5.5c0 4.1 2.8 7.9 7 9.5 4.2-1.6 7-5.4 7-9.5V6Z" /><path d="m9.2 12 2 2 4-4" /></>,
  shield_alert: <><path d="M12 3 5 6v5.5c0 4.1 2.8 7.9 7 9.5 4.2-1.6 7-5.4 7-9.5V6Z" /><path d="M12 8.5v4M12 15.5h.01" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" /></>,
  user_plus: <><circle cx="10" cy="8" r="4" /><path d="M3 20.5a7 7 0 0 1 12.5-4.3M18.5 14v6M15.5 17h6" /></>,
  video: <><rect x="3" y="6" width="12.5" height="12" rx="2.5" /><path d="m15.5 10.5 5.5-3v9l-5.5-3" /></>,
  video_off: <><path d="M15.5 13.5v2A2.5 2.5 0 0 1 13 18H5.5A2.5 2.5 0 0 1 3 15.5v-7A2.5 2.5 0 0 1 5.5 6h1M10.5 6H13a2.5 2.5 0 0 1 2.5 2.5v1.5l5.5-3v9l-1.8-1" /><path d="m3 3 18 18" /></>,
  trash: <path d="M4.5 7h15M10 11v6M14 11v6M6.5 7l.8 12a2 2 0 0 0 2 1.8h5.4a2 2 0 0 0 2-1.8l.8-12M9.5 7V4.8a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V7" />,
  verified: <><path d="m12 3 2.1 2.1 3-.2.7 2.9 2.5 1.6-1.3 2.6 1.3 2.6-2.5 1.6-.7 2.9-3-.2L12 21l-2.1-2.1-3 .2-.7-2.9-2.5-1.6L5 12 3.7 9.4l2.5-1.6.7-2.9 3 .2Z" /><path d="m8.7 12.2 2.1 2.1 4.5-4.6" /></>,
};

/**
 * @param {{ name: keyof typeof PATHS, className?: string, title?: string }} props
 */
export function Icon({ name, className = "", title }) {
  return (
    <svg
      aria-hidden={title ? undefined : true}
      aria-label={title}
      role={title ? "img" : undefined}
      className={`icon ${className}`}
      fill="none"
      focusable="false"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.75"
      viewBox="0 0 24 24"
    >
      {PATHS[name] ?? PATHS.help}
    </svg>
  );
}
