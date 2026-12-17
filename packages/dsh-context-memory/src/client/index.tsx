/**
 * Browser half of dsh-context-memory: its own main panel, opened from a sidebar entry.
 *
 * Two services are injected by their runtime identity, not by the packages that provide
 * them: the slot registry is `slots`, the dictionary registry is `locale`. The label and
 * every string inside the component are translated through this plugin's own namespace,
 * which is why the panel follows the UI language instead of the plugin author's.
 *
 * The entry used to live in the Settings page. It moved to the sidebar because memory is
 * something consulted while working, not something configured once: the sidebar owns the
 * launcher row and the selected state, this plugin owns the panel the row opens.
 *
 * @module client
 */

import type { Context } from '@deepseek-ai/cordis'
import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: the `main` keyed slot and the `sidebar.panellist` list are declared by
// ui-layout and ui-sidebar, and both augmentations must be in scope to register.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

import { NS, en, zh } from './locales.js'
import { MemoryPanelIcon } from './PanelIcon.js'
import { ContextMemoryPanel } from './view.js'

export const inject = ['slots', 'locale']

type ClientContext = Context & { slots: SlotRegistry; locale: LocaleRuntime }

/**
 * Declaring the namespace is what lets the registration below name it: the host's
 * `LocaleNamespaceMap` is merge-extensible and `locale: NS` is checked against it,
 * so an undeclared namespace does not type-check at all.
 */
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    contextMemory: keyof typeof zh
  }
}

/** Identity shared by the sidebar row and the main panel it opens. */
export const PANEL_ID = 'context-memory' as MainPanelId

export function apply(ctx: ClientContext): void {
  // `zh` is the key-set source of truth, matching the official client plugins.
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-context-memory: dictionaries')
  const t = ctx.locale.bind(NS)

  // The panel itself: a global panel selected by the sidebar row below, with no Session
  // binding — memory is read across sessions, so it must not be torn down with one.
  // Registered through `inject` so a host without the layout service keeps working.
  ctx.slots.inject('main', () => ctx.slots.register(
    {
      name: 'main',
      key: PANEL_ID,
      locale: NS,
    },
    ContextMemoryPanel,
  ))

  // The launcher row. The sidebar renders the button, resolves the label, and reports
  // selection through the icon share; this registration supplies all three.
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
    {
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: 60,
      label: () => t('nav'),
      locale: NS,
    },
    MemoryPanelIcon,
  ))
}
