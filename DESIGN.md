---
name: Alpine Editorial Math Workbench
projectId: '8720292552287056186'
designSystemId: assets/922bab2e57d64a4da7dbe412e411e1e6
colors:
  background: '#F6F4EF'
  surface: '#FFFFFF'
  surface-inset: '#FAF8F4'
  surface-mist: '#EEF3F5'
  border-hairline: '#E4DFD3'
  border-control: '#CFC9BC'
  primary: '#0B0819'
  on-primary: '#FFFFFF'
  secondary: '#4E8490'
  on-secondary: '#FFFFFF'
  secondary-soft: '#E6F1F4'
  sky-accent: '#9FD7F2'
  sky-mist: '#D9ECF5'
  on-background: '#0B0819'
  on-surface: '#0B0819'
  on-surface-muted: '#5E6573'
  warning: '#B86B11'
  warning-soft: '#FDF4E7'
  danger: '#B33F46'
  danger-soft: '#FCEEEF'
  method: '#4E8490'
  method-soft: '#E6F1F4'
typography:
  display:
    fontFamily: '"Space Grotesk", "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: 32px
    fontWeight: '700'
    lineHeight: 42px
    letterSpacing: -0.01em
  headline-md:
    fontFamily: '"Space Grotesk", "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: 20px
    fontWeight: '600'
    lineHeight: 28px
  label-eyebrow:
    fontFamily: '"Space Grotesk", "PingFang SC", sans-serif'
    fontSize: 11px
    fontWeight: '600'
    lineHeight: 16px
    letterSpacing: 0.12em
  body-md:
    fontFamily: '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 24px
  code-math:
    fontFamily: '"Space Mono", ui-monospace, monospace'
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 24px
rounded:
  badge: 2px
  control: 4px
  card: 6px
  pill: 9999px
spacing:
  unit: 8px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
---

# Design System: Math Error Notebook — Alpine Editorial Workbench
**Project ID:** `8720292552287056186`

## 1. Visual Theme & Atmosphere

This design system embodies **editorial academic minimalism** fused with an **alpine mountaineering narrative ("勇攀知识高峰")**. Designed for prolonged, high-focus junior high mathematics revision, it replaces distracting gamification and sterile cold grays with the quiet clarity of an alpine base camp at dawn.

The entire workspace rests on a **Soft Morning-Mist Cream (`#F6F4EF`)** canvas that reduces eye fatigue, paired with **Pure Warm White (`#FFFFFF`)** work surfaces separated strictly by **1px architectural hairlines (`#E4DFD3`)** instead of heavy drop shadows. Every mistake is reframed as a topographic contour on the climb toward mastery, visually anchored by the alpine rock-climber hero banner blending cool mountain sky into warm morning mist.

## 2. Color Palette & Roles

* **Morning-Mist Cream (`#F6F4EF`)** — Primary global canvas background; creates a warm, paper-like, low-glare reading environment.
* **Pure Warm White (`#FFFFFF`)** — Elevated primary work surfaces, diagnostic panels, hero banner card, and history cards.
* **Alabaster Tint (`#FAF8F4`)** — Recessed analytical sub-surfaces, upload dropzone fill, inset proof panels, and subtle hover washes.
* **Warm Mist Sand (`#E4DFD3`)** — 1px hairline structural borders, dividers, and drafting-grid rules.
* **Deep Midnight Ink (`#0B0819`)** — Primary ink for headlines, math content, left navigation rail, and solid primary CTA buttons.
* **Pure White (`#FFFFFF`)** — High-contrast text on Deep Midnight Ink and Alpine Teal controls.
* **Alpine Teal (`#4E8490`)** — Secondary brand accent for active navigation highlight, knowledge altitude progress bars, mastery badges, and primary button hover state.
* **Misty Ridge Blue (`#D9ECF5`) / Soft Teal Wash (`#E6F1F4`)** — Atmospheric tint for eyebrow badges, knowledge category pills, and selected states.
* **Crisp Alpine Sky (`#9FD7F2`)** — Subtle highlight accent echoing the alpine sky photography.
* **Granite Slate (`#5E6573`)** — Secondary metadata, timestamps, captions, and subdued labels.
* **Amber Ochre (`#B86B11`) on Soft Sand (`#FDF4E7`)** — Pitfall warnings ("易错警示 / 登顶锦囊") and pending confirmation notices.
* **Terracotta Red (`#B33F46`) on Soft Blush (`#FCEEEF`)** — Error origin callouts, deduction alerts, and destructive actions.

## 3. Typography Rules

* **Structural Display & Eyebrows:** Geometric sans-serif (`Space Grotesk` paired with `PingFang SC` / `Microsoft YaHei`) used for display titles, step indices (`STEP 01`), metric numerals (`tabular-nums`), and uppercase eyebrow tags with wide `0.12em` letter-spacing.
* **Academic Body & Math Copy:** Clean humanist CJK sans-serif (`Noto Sans SC` / `PingFang SC` / `Microsoft YaHei`) at `14px`–`15px` with generous `1.65`–`1.95` line-height so KaTeX inline fractions, radicals, and superscripts breathe comfortably.
* **Technical Indices:** Monospace (`Space Mono`) for altitude readouts, record codes, and structured step counters.

## 4. Component Stylings

* **Buttons:**
  * *Primary Action:* Crisp `4px` corner radius, solid Deep Midnight Ink (`#0B0819`) fill with Pure White (`#FFFFFF`) text; shifts cleanly to Alpine Teal (`#4E8490`) on hover.
  * *Secondary / Soft Action:* Warm White (`#FFFFFF`) or Soft Teal Wash (`#E6F1F4`) with `1px` Warm Mist Sand (`#E4DFD3`) border and `#0B0819` text.
* **Cards/Containers:** Crisp `6px` corners on Pure Warm White (`#FFFFFF`) with `1px solid #E4DFD3` hairline borders and zero blurred drop shadows; recessed sub-cards use Alabaster Tint (`#FAF8F4`).
* **Inputs/Forms:** `4px` corners, Pure Warm White (`#FFFFFF`) fill, `1px solid #CFC9BC` border; focus state highlights sharply in Deep Midnight Ink (`#0B0819`) or Alpine Teal (`#4E8490`).
* **Alpine Summit Hero Banner:** Full-width `6px` bordered Pure Warm White card combining left-aligned editorial typography and 3 tabular altitude metric tiles with the right-aligned alpine climber photograph softly feathered into the warm white surface.
* **Left Navigation Rail:** Fixed `216px` Deep Midnight Ink (`#0B0819`) vertical sidebar with Alpine Teal (`#4E8490`) active tab indicator and a compact bottom "知识海拔" (Knowledge Altitude) progress card.

## 5. Layout Principles

* **Desktop-First Two-Pane Workbench:** Fixed `216px` left navigation rail paired with a fluid Morning-Mist Cream (`#F6F4EF`) main canvas (`max-width: 1920px`, `28px` horizontal padding).
* **8px Baseline Cadence:** Consistent `8px / 16px / 24px / 32px` spacing rhythm across panels, metric cards, and form groups.
* **Asymmetric Analytical Split:** `0.84fr : 1.16fr` two-column workspace placing problem capture on the left and the expansive paper-like diagnostic report on the right, followed by a balanced 3-column history grid below.
