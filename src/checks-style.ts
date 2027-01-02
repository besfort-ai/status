/**
 * The styles that only the page with all checks needs, loaded after public/style.css. They are not a file in
 * public/, because everybody can read those.
 */
export const checksStyle = `
.intro.old { background: var(--track); color: var(--ink); }
.grey { fill: #8b8b83; }
.head + .facts { margin-top: 8px; }
.facts a { color: inherit; text-decoration-color: var(--line); text-decoration-thickness: 1px; text-underline-offset: 4px; }
.facts a:hover { color: var(--ink); text-decoration-color: var(--lime-line); }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { padding: 4px 8px 4px 0; text-align: left; font-size: 0.9375rem; font-weight: 600; }
th { color: var(--mute); font-size: 0.875rem; font-weight: 400; }
button[aria-disabled] { background: var(--mute); cursor: default; }
.old > .kpis, .old > .panel, .old > section { opacity: .6; }
#test:not(:empty) { margin-top: 8px; font-weight: 600; }
.messages a { display: inline-block; margin-top: 8px; padding-block: 8px; color: inherit; font-weight: 600; text-decoration-color: var(--line); text-decoration-thickness: 1px; text-underline-offset: 4px; }
.messages a:hover { text-decoration-color: var(--lime-line); }
.amounts { margin-top: 12px; color: var(--mute); }
.amounts li { padding: 12px 0; border-bottom: 1px solid var(--line); }
.amounts strong { color: var(--ink); font-weight: 600; font-variant-numeric: tabular-nums; }
.amounts .state { color: var(--ink); }
.amounts .state.work { color: var(--on-fill); }
.amounts .state.down { color: #fff; }
.amounts .head > :first-child { min-width: 0; overflow-wrap: anywhere; }
.meter { display: block; width: 100%; height: 8px; margin-top: 8px; border-radius: 99px; background: var(--track); }
@media (min-width: 760px) {
  th, td { min-width: 100px; padding-right: 24px; }
  td { font-size: 1.0625rem; }
}
@media (max-width: 379px) { th, td { padding-right: 4px; font-size: 0.8125rem; } }
@media (forced-colors: active) { .meter { border: 1px solid; } }

/* The page with all checks: wider and denser than the public one. */
body.checks { max-width: 1280px; font-size: 0.9375rem; font-variant-numeric: tabular-nums; }
.checks .intro { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 24px; padding: 16px 24px; border-radius: 16px; }
.checks .brand { margin: 0; }
.checks .logo { width: 38px; margin: 0; }
.checks h1 { flex: 1 1 14rem; min-width: 0; font-size: 1.625rem; line-height: 1.15; }
.checks .intro p { margin: 0; font-size: 0.875rem; }
.checks main { padding: 12px 0 0; }
.checks section { padding: 16px 0; }
.checks h2 { font-size: 1.125rem; }
.checks h3 { min-width: 0; font-size: 1rem; overflow-wrap: anywhere; }
.nowrap { white-space: nowrap; }
.sub { color: var(--mute); font-size: 0.8125rem; overflow-wrap: anywhere; }

.kpis { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.kpi, .card, .checks .service, .checks .cards > li { min-width: 0; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; }
.kpi.bad { border-color: var(--red); box-shadow: inset 0 3px var(--red); }
.kpi.warn { border-color: var(--amber); box-shadow: inset 0 3px var(--amber); }
.checks .kpi h2 { color: var(--mute); font: 600 0.8125rem/1.4 Inter, system-ui, sans-serif; letter-spacing: 0; }
.value { font: 600 1.5rem/1.3 var(--display); letter-spacing: -.02em; }
.value small { color: var(--mute); font: 400 0.8125rem Inter, system-ui, sans-serif; letter-spacing: 0; }
.checks .meter { height: 6px; margin: 4px 0 6px; flex-basis: 100%; }
.meter .low { fill: var(--lime-line); }
.meter .mid { fill: var(--amber); }
.meter .high { fill: var(--red); }
.meter .stale { fill: var(--mute); }
.meter .mark { fill: var(--ink); }
.dots { display: flex; flex-wrap: wrap; gap: 4px; margin: 2px 0 4px; }
.dot { display: inline-block; width: 10px; height: 10px; border: 2px solid var(--lime-line); border-radius: 99px; background: var(--lime); }
.dot.idle { border-color: var(--mute); background: transparent; }
.dot.limited { border-color: var(--amber); background: var(--amber); }
.dot.down { border-color: var(--red); border-radius: 2px; background: var(--red); }
.stale .dot { border-color: var(--mute); background: var(--track); }
.counts { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 10px; }
.counts div { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; min-width: 0; }
.counts dt { color: var(--mute); font-size: 0.8125rem; }
.counts dd { font-weight: 600; }
.counts.pills { display: flex; flex-wrap: wrap; gap: 8px; }
.pills div { padding: 6px 14px; border: 1px solid var(--line); border-radius: 99px; gap: 10px; }
.kpi.stale, .pills.stale, .card.stale { color: var(--mute); background: var(--paper); }

.tabs { display: flex; gap: 4px; margin-top: 12px; overflow-x: auto; border-bottom: 1px solid var(--line); }
.tabs a { flex-shrink: 0; padding: 10px 14px; border-bottom: 3px solid transparent; color: var(--mute); font-weight: 600; text-decoration: none; white-space: nowrap; }
.tabs a:hover { color: var(--ink); }
.tabs a[aria-selected="true"] { border-color: var(--lime-line); color: var(--ink); }
.tabs a:focus-visible { outline-offset: -3px; }
.panel { scroll-margin-top: 60px; }

.attention li { border-left: 4px solid var(--amber); margin-top: 6px; background: var(--paper); border-radius: 6px; }
.attention li.bad { border-color: var(--red); }
.attention a { display: block; padding: 6px 12px; color: inherit; font-weight: 600; text-decoration: none; overflow-wrap: anywhere; }
.attention a:hover { text-decoration: underline; }
.latest { white-space: pre-line; overflow-wrap: anywhere; }

.checks .cards, .checks .services { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(17rem, 100%), 1fr)); gap: 8px; margin-top: 10px; }
.checks .cards > li, .checks .service { margin: 0; }
.checks .amounts li.head { flex-wrap: wrap; align-content: start; row-gap: 0; }
.checks .service h2 { font-size: 1rem; }
.checks .service .bars { height: 24px; margin: 8px 0; }
.checks .service .ends { margin: -4px 0 4px; font-size: 0.75rem; }
.checks .service details { margin: 4px 0 0; }
.table-scroll { max-width: 100%; overflow-x: auto; }
.checks th, .checks td { min-width: 0; padding-right: 4px; font-size: 0.75rem; white-space: nowrap; }
.window { margin-top: 10px; }
.window .head { align-items: baseline; font-weight: 600; }
.mute form { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.mute button { padding: 6px 12px; font-size: 0.8125rem; }
.mute h3 { min-width: 0; overflow-wrap: anywhere; }
.badge { padding: 1px 10px; border: 1px solid var(--line); border-radius: 99px; font-size: 0.8125rem; font-weight: 600; white-space: nowrap; }
.badge.busy, .badge.ok { border-color: var(--lime); background: var(--lime); color: var(--on-fill); }
.badge.limited, .badge.warn { border-color: var(--amber); background: var(--amber); color: var(--on-fill); }
.badge.down { border-color: var(--red); background: var(--red); color: #fff; }
.stale .badge { border-color: var(--mute); background: transparent; color: var(--mute); }

@media (min-width: 360px) { .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (min-width: 760px) {
  body.checks { padding: 16px 20px; }
  .checks main { padding-inline: 0; }
  .checks footer { padding-inline: 0; }
  .kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (min-width: 1100px) { .kpis { grid-template-columns: none; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); } }
@media (forced-colors: active) {
  .badge, .dot { border: 1px solid; }
  .dot { forced-color-adjust: none; border-color: CanvasText; background: CanvasText; }
  .dot.idle { background: Canvas; }
  .checks .meter rect { fill: CanvasText; }
  .checks .meter rect.mark { fill: Highlight; }
  .tabs a[aria-selected="true"] { border-color: Highlight; }
}
@media (max-width: 379px) { .checks th, .checks td { padding-right: 2px; font-size: 0.6875rem; } }
.checks section > .counts { margin-top: 8px; }
.kpi .counts { display: flex; flex-wrap: wrap; }
.kpi .counts div { justify-content: flex-start; white-space: nowrap; }
@media (min-width: 760px) { .checks .intro { min-height: 88px; } }
/* On paper every view is there, one below the other. */
@media print { .checks .panel[hidden] { display: block; } .tabs { display: none; } }
`;
