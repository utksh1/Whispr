# Frontend design

How the Whispr browser client looks, moves and is put together, and why. Read this before adding a screen or a component. The protocol and data flows are in [SYSTEM_DESIGN.md](./SYSTEM_DESIGN.md); this document covers only the interface.

## Direction

Whispr is a private messenger, so the interface aims to feel calm, personal and trustworthy. It should not look like a dashboard or a crypto product. The visual language is editorial:

- **Paper and forest.** The base is a warm off-white. Brand colour is a deep forest green. A pollen-lime accent marks the few things that should catch the eye, such as unread counts and the current setup step.
- **Ink surfaces.** "Ink" is a deep forest surface that stays dark in both themes. It is used for the brand mark, the sign-in story, the "what the server holds" ciphertext panel and calls to action.
- **Type pairing.** Geist carries the interface. Instrument Serif italic is used for one accent phrase per headline ("Make it *yours.*"). Geist Mono is used for anything a person compares or copies: safety numbers, pairing codes and recovery keys.
- **One shape motif.** A speech-bubble corner (`--radius-tail`) repeats on bubbles, the brand mark, feature icons and empty-state icons.
- **Honest product surfaces.**
  - The landing page demonstrates the real cipher suite instead of showing invented statistics, testimonials or fake data.
  - Its status section lists what does not work yet, taken from the README status table.

## Library decisions

| Need | Choice | Why | Rejected |
| --- | --- | --- | --- |
| Components | None (own primitives on native elements) | The app has a small number of controls. Native `<dialog>`, `<details>`, radio groups and `role="switch"` give focus trapping, Escape handling and keyboard support for free. A kit would add weight and a generic look. | shadcn/Radix (a second styling system, mostly unused), MUI/Mantine (heavy, recognisable defaults) |
| Styling | Plain CSS on design tokens; Tailwind v4 kept for preflight and `sr-only` | Themes become one block of variable overrides. Selectors stay readable next to the markup. | CSS-in-JS (runtime cost), utility-only markup (unreadable for this much custom design) |
| Motion | CSS first; `motion` 12 (MIT) for layout and presence animation | Shared-layout indicators (`layoutId`), list reordering and exit animations need a library. Everything else is CSS. `LazyMotion` with `strict` loads the `domMax` features (needed for `layoutId`) as a separate chunk after first paint, so the initial bundle stays small. | GSAP (licence terms and size for features we do not use), Lenis (scroll-jacking hurts a chat app), Three.js (no 3D need) |
| Route transitions | React `<ViewTransition>` (`experimental.viewTransition`) | Built into React 19.2 and Next 16. Browsers without the View Transitions API simply swap pages. | Hand-rolled AnimatePresence routing |
| Scroll reveals | CSS `animation-timeline: view()` | No JavaScript, no IntersectionObserver churn. Unsupported browsers show content immediately. | Scroll listeners, GSAP ScrollTrigger |
| Fonts | `next/font/google` (self-hosted at build) | No third-party requests at runtime, and no layout shift. | Google Fonts CDN |

The only new runtime dependency is `motion@^12` (MIT).

## Design system

All of it lives in `client/src/styles`, imported in cascade order by `src/app/globals.css`:

| File | Contents |
| --- | --- |
| `tokens.css` | Raw palette, type scale, spacing (4px base), radii, motion durations and easings, layout sizes, z-index scale, light and dark semantic colours, ink, elevation |
| `base.css` | Document defaults, `.icon` sizing, type helpers (`.eyebrow`, `.serif`, `.mono`, `.lede`), brand mark, skip link, grain texture, view-transition and reduced-motion rules |
| `primitives.css` | Buttons, icon buttons and tooltips, fields, inputs, select, checkbox, switch, segmented control, chips, notices, cards, code display, `kbd`, menus, dialogs |
| `shell.css` | App frame: side rail, phone header and tab bar, account menu, page header and sections, row lists, empty states, command palette, loading and skeletons |
| `messenger.css` | Inbox, conversation rows, avatars, thread, bubbles, identity panel, composer, attachments, calls |
| `auth.css` | Sign-in, setup steps, profile and device setup, pairing, recovery key, first-run welcome |
| `pages.css` | Contacts, activity, security, settings, help |
| `landing.css` | Public landing page and its demos |

Rules for new work:

- **Use the semantic tokens.** Write `--fg`, `--surface`, `--brand`, `--danger-soft` and so on, never raw colours. A new colour belongs in both theme blocks of `tokens.css`.
- **Use the right inverse token.**
  - `--surface-inverse` flips with the theme: tooltips, skip link.
  - `--ink` stays dark in both themes: brand mark, sign-in story, ciphertext panel, source tile, CTA.
  - Lime accent text belongs on `--ink` only.
- **Theme switching.**
  - The theme is a `data-theme` attribute on `<html>`, set by an inline script before first paint, so there is no flash.
  - `lib/ui/theme.js` stores the choice (`system`, `light` or `dark`) in `localStorage` under `whispr-theme`, and follows the OS setting and other tabs.

### Component matrix

| Area | Component | File | Notes |
| --- | --- | --- | --- |
| Frame | `AppChrome` | `components/ui/AppChrome.js` | Chooses the bare, workspace or minimal frame from the account state. Provides the account context. |
| | `WorkspaceFrame`, `MinimalFrame` | `components/ui/WorkspaceFrame.js` | Rail plus main area, route view transition, sign-out error banner |
| | `SideRail`, `MobileHeader`, `TabBar`, `AccountMenu`, `ThemeControl` | `components/ui/AppNavigation.js` | Shared-layout active indicator. The account menu is a disclosure, not an ARIA menu. |
| | `CommandsProvider`, `useRegisterCommands` | `components/ui/CommandPalette.js` | ⌘K / Ctrl+K. A combobox plus listbox on a native `<dialog>`; ranking is in `lib/ui/command-search.js`. |
| | `ConfirmProvider`, `useConfirm` | `components/ui/Dialog.js` | Promise-based replacement for `window.confirm`. Cancel gets initial focus. |
| Page | `PageHeader`, `PageSection`, `EmptyState` | `components/ui/Page.js` | `EmptyState level={1}` when the state is the whole page |
| States | `LoadingScreen`, `*Skeleton` | `components/ui/LoadingScreen.js`, `Skeleton.js` | Both fade in after a short delay, so fast loads never flash them |
| Auth | `SignIn` | `components/auth/SignIn.js` | One action: Continue with Google |
| Onboarding | `SetupSteps`, `ProfileForm`, `DeviceGate`, `Welcome` | `components/onboarding/*`, `components/account/ProfileForm.js`, `components/ui/DeviceGate.js` | Three-step progress. The pairing code is a single text node, so it can be selected and copied. |
| Messenger | `Messenger`, `ConversationList`, `Thread`, `Composer`, `IdentityPanel`, `CallPanel`, `Avatar` | `components/messenger/*` | Bubble runs (`markRuns`) group messages within 5 minutes; only newly arrived bubbles animate. |
| Account | `DeviceSettings`, `ActivityFeed` | `components/account/*` | Revoking a device asks through `useConfirm`. The pairing-code field formats digits as you type. |
| Brand | `CipherText` | `components/brand/CipherText.js` | Text resolves out of base64url glyphs. Screen readers get the plain text, and reduced motion skips the effect. Keep it off LCP elements, because each frame repaints the element. |
| Landing | `LandingNav`, `SealDemo`, `SafetyDemo` | `components/landing/*` | See below |

## Landing page demos

Both demos run real Whispr code on throwaway keys made in the tab. Nothing is sent anywhere.

- **`SealDemo`** loads `@hpke/core` and `lib/whispr/encoding` on demand. It seals the typed text with the same suite the messenger uses (HPKE RFC 9180: DHKEM P-256, HKDF-SHA256, AES-256-GCM) and the same 256-byte padding, shows the ciphertext and its padded size, and opens it with the recipient key. "Change one byte in transit" flips one ciphertext bit, and AES-GCM then refuses to open it.
- **`SafetyDemo`** calls `lib/whispr/keys.safetyNumber` with two freshly generated identity keys, computed from each side. "Swap their key in transit" replaces the key one side holds, and every group changes.

## Motion

| Layer | Used for | Rules |
| --- | --- | --- |
| CSS transitions | Hover, press (`scale(0.97)`), focus, switches, disclosure height (`interpolate-size`, `::details-content`) | Durations come from the tokens: 120ms (press), 160 (fast), 220 (base), 320 (slow), 560 (reveal) |
| CSS keyframes | New bubbles, empty states, setup screens, ringing call, loading mark, skeleton shimmer | Only `transform` and `opacity` are animated |
| CSS scroll timelines | Landing reveals | Wrapped in `@supports` and `prefers-reduced-motion: no-preference` |
| `motion` | Rail and tab active indicators (`layoutId`), conversation reordering, notice and banner presence, call panel entrance, account menu | Springs are defined in `lib/ui/motion.js`. `MotionConfig reducedMotion="user"`. |
| View transitions | Route changes inside the app | 140ms out, 260ms in |

With reduced motion, every animation and transition is cut to near zero and the scramble effect is skipped. State changes still show; nothing waits for an animation to finish.

## Accessibility

- **Landmarks.** Every page has one `h1`, a skip link, and named landmarks (`Primary`, `Tabs`, `Conversations`, `Site`, `Footer`).
- **Icon-only controls.** They carry an `aria-label`. The visual tooltip repeats it and is never the only name.
- **Dialogs and disclosures.** These use native `<dialog>` and `<details>`. The command palette is a combobox with `aria-activedescendant`.
- **Status changes.** These are announced through `role="status"`, `role="alert"` or `aria-live`. The thread is `role="log"`.
- **Contrast.** Colours were checked with axe on both themes. The light `--fg-subtle` was darkened to pass AA on the paper background.

The e2e test (`client/browser-tests/messaging.browser.cjs`) drives the whole app through accessible names, so a renamed control fails the test.

## Results (December 2026)

| Check | Result |
| --- | --- |
| `npm run lint` | Clean |
| `npm test` (Vitest) | 99 tests passed, including new tests for command search and message runs |
| `npm run build` | Passes; all 10 routes prerender statically |
| Browser e2e (Postgres and S3 via `api/scripts/with-test-db.sh`, `WHISPR_BROWSER_DB=1`) | Passes: enrollment, setup, welcome, messaging, unread counts, safety numbers, pairing and history copy, recovery, media, a video call, delete and revoke dialogs, archive import, alerts. Checks for no horizontal overflow at 360–1920px. |
| axe-core (WCAG 2.2 A/AA plus best practice), `/`, `/app` signed out, 404, light and dark, 1440 and 390px | No violations |
| Lighthouse, landing page, desktop | Performance, accessibility, best practices and SEO all 100. LCP 0.8s, CLS 0, TBT 0ms. |
| Lighthouse, landing page, mobile (simulated slow 4G, 4× CPU) | Performance 94–100, accessibility, best practices and SEO 100. LCP 0.9–3.1s, CLS 0, TBT 40–70ms. |

## Limitations and follow-ups

- **Lighthouse coverage.** Lighthouse ran only on the public landing page. Signed-in screens need a live session, so they were checked by screenshots and the e2e test, not by Lighthouse or axe.
- **Browser coverage.** Visual checks used Chromium only. Scroll timelines and `::details-content` animation degrade to instant changes in browsers without support; this is intended but was not checked by eye in Firefox or Safari.
- **Command palette conversations.** The palette lists conversations only after Messages has been opened in the session, because the messenger registers them.
- **Expensive effects.** `backdrop-filter` on the sticky headers is the most expensive effect on very low-end devices.
