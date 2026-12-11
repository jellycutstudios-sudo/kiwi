---
name: pos-ui-ux
description: >-
  Lightweight POS UI/UX design and audit guide tailored for DineOS / Kiwi POS.
  Use when designing, refining, or auditing POS screens, modals, settings,
  tables, KDS, or storefront views so changes stay fast, touch-friendly,
  accessible in light/dark mode, and consistent with existing theme tokens.
---

# Kiwi POS UI/UX Guidelines

Use this skill when modifying or reviewing UI/UX in DineOS / Kiwi POS. Keep every change lightweight, touch-friendly, and faithful to the existing architecture—never break existing flows or slow down low-power POS terminals.

## 1. Stack & Theme Guardrails (Zero Bloat)
- **Use existing tokens only:** Anchor colors and surfaces to `src/styles/theme.css` (`--bg`, `--surface`, `--surface-2`, `--border`, `--text`, `--text-2`, `--text-3`, `--accent`, `--success`, `--warning`, `--danger`, `--pay`) and existing aliases in `src/index.css`. Support both `[data-theme="light"]` and `[data-theme="dark"]`.
- **No heavy dependencies:** Never introduce Tailwind, external UI kits, GSAP/animation libraries, or remote CDN fonts. Keep local `@fontsource` fonts and `lucide-react` icons.
- **Keep runtime fast:** Avoid expensive `backdrop-filter` blurs, stacked box-shadows, or continuous CSS/JS animations on POS, Orders, Tables, and KDS screens. Keep transitions within `--duration-fast` (`110ms`) / `--duration-normal` (`160ms`).

## 2. Touch-First Cashier & Waiter Ergonomics
- **Touch targets:** Make primary interactive buttons, inputs, tabs, and presets at least `40px–44px` tall with `touchAction: 'manipulation'` and clear spacing (`>= 8px` gap) to prevent mis-taps during rush hours.
- **No layout shift:** Active/selected states must use matching box dimensions, borders, or weight styles that do not wrap single-line labels onto two lines or push adjacent controls sideways.
- **Zero-popup rule for frequent actions:** Keep high-frequency cashier flows (UPI, Card, Cash, Discount, Tip, Split, Reprint) inline with 1–2 taps whenever possible instead of opening nested confirmation or form popups.
- **Instant legibility:** Use `fontVariantNumeric: 'tabular-nums'` on every currency value, subtotal, tax, tip, discount, and split breakdown column.

## 3. Clarity, Separation & Organization
- **Status vs. Action separation:** Never disguise an action button inside a status label or vice versa (e.g., show `✓ Printed` or `✓ SPLIT` as a passive badge, and keep the clickable action explicitly labeled **`Reprint`**).
- **Separate distinct tools:** Give logically distinct controls (**Discount**, **Tip**, **Split**) separate entry points and clean minimal groups rather than cramming them into one ambiguous button.
- **Show financial proof on settled bills:** When an order is settled via Split, Discount, Tip, or Voucher, display the exact breakdown (`Cash`, `UPI`, `Card`, share labels, refs) in Order Details and Transactions—never leave the cashier guessing from totals alone.
- **Visual quietness:** Prefer subtle surfaces (`--surface-2`, dashed hairline separators) over heavy double borders, redundant shadows, or decorative chrome.

## 4. Safe Refactor & Verification Checklist
- Keep business/payment/print logic decoupled from layout edits; preserve accessibility attributes (`aria-label`, `role`, `title`) relied on by existing tests.
- After UI edits, verify cleanly:
  1. Relevant unit tests pass (`npm test`)
  2. ESLint reports 0 errors (`npm run lint`)
  3. Production bundle compiles cleanly (`npm run build`)
