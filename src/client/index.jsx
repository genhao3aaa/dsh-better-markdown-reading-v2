/** Browser entry for Better Markdown Reading v2. */
import React from 'react'
import { Reader } from './Reader.jsx'

export const name = 'better-markdown-reading-v2'
export const inject = ['slots', 'documentPreviews']

export function apply(ctx) {
  ctx.effect(() => ctx.documentPreviews.register({
    id: 'better-markdown-reading-v2',
    extensions: ['md', 'markdown'],
    priority: 'extension',
    title: () => '精读 2',
    loading: 'text-pages',
    wrap: false,
  }), 'bmr-v2: preview metadata')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
    name: 'sidebar.right.tab.document',
    key: 'better-markdown-reading-v2',
  }, Reader)), 'bmr-v2: reader body')
}

export { Reader }
