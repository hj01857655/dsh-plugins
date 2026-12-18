/**
 * The sidebar's theme-studio entry icon.
 *
 * Drawn inline rather than borrowed from the icon package: this plugin ships one
 * glyph, and a runtime dependency on `dsh-client-ui-primitives` would have to
 * resolve inside every host that loads the panel. The sidebar owns the button,
 * the label and the selected state around this; the glyph only fills the square
 * it is given.
 *
 * @module client/PanelIcon
 */

import type { ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the palette glyph at the edge the sidebar asks for.
 * @param props - the sidebar's icon share: requested edge and selection state.
 * @returns the icon element.
 */
export function ThemeStudioIcon({ size, active }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return (
    <span
      aria-hidden="true"
      style={{ fontSize: Math.max(12, Math.round(size * 0.78)), lineHeight: 1, opacity: active ? 1 : 0.72 }}
    >
      🎨
    </span>
  )
}
