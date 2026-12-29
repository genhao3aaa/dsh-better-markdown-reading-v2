/**
 * Better Markdown Reading v2 — hand-drawn inline icons.
 * 24px grid, 1.7 stroke, currentColor; no external assets or icon packages.
 */
import React from 'react'

function Svg({ size = 18, strokeWidth = 1.7, children, ...rest }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  )
}

export function IconOutline(props) {
  return (
    <Svg {...props}>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.6" cy="6" r="1" fill="currentColor" stroke="none" />
      <circle cx="4.6" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="4.6" cy="18" r="1" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function IconSearch(props) {
  return (
    <Svg {...props}>
      <circle cx="10.8" cy="10.8" r="6.6" />
      <path d="M15.7 15.7 20.5 20.5" />
    </Svg>
  )
}

export function IconQuote(props) {
  return (
    <Svg {...props}>
      <path d="M9.4 7.5H6.1a3.1 3.1 0 0 0-3.1 3.1v1.7a2.7 2.7 0 0 0 2.7 2.7h1.7c.3 0 .5.2.5.5v1c0 1.1-.7 2-1.9 2.4" />
      <path d="M20.5 7.5h-3.3a3.1 3.1 0 0 0-3.1 3.1v1.7a2.7 2.7 0 0 0 2.7 2.7h1.7c.3 0 .5.2.5.5v1c0 1.1-.7 2-1.9 2.4" />
    </Svg>
  )
}

export function IconSliders(props) {
  return (
    <Svg {...props}>
      <path d="M4 6h5.2M13.2 6H20M4 12h8.2M16.2 12H20M4 18h2.4M10.4 18H20" />
      <circle cx="11.2" cy="6" r="2" />
      <circle cx="14.2" cy="12" r="2" />
      <circle cx="8.4" cy="18" r="2" />
    </Svg>
  )
}

export function IconSun(props) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.6v2.2M12 19.2v2.2M4.4 4.4l1.6 1.6M18 18l1.6 1.6M2.6 12h2.2M19.2 12h2.2M4.4 19.6 6 18M18 6l1.6-1.6" />
    </Svg>
  )
}

export function IconMoon(props) {
  return (
    <Svg {...props}>
      <path d="M20.2 14.6A8.4 8.4 0 0 1 9.4 3.8a8.4 8.4 0 1 0 10.8 10.8Z" />
    </Svg>
  )
}

export function IconClose(props) {
  return (
    <Svg {...props}>
      <path d="M6 6l12 12M18 6 6 18" />
    </Svg>
  )
}

export function IconChevronUp(props) {
  return (
    <Svg {...props}>
      <path d="M6 14.5 12 8.5l6 6" />
    </Svg>
  )
}

export function IconChevronDown(props) {
  return (
    <Svg {...props}>
      <path d="M6 9.5 12 15.5l6-6" />
    </Svg>
  )
}

export function IconArrowUp(props) {
  return (
    <Svg {...props}>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </Svg>
  )
}

export function IconArrowDown(props) {
  return (
    <Svg {...props}>
      <path d="M12 5v14M6 13l6 6 6-6" />
    </Svg>
  )
}

export function IconReset(props) {
  return (
    <Svg {...props}>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.3-5.4" />
      <path d="M4.2 4.6v4.2h4.2" />
    </Svg>
  )
}

export function IconCheck(props) {
  return (
    <Svg {...props}>
      <path d="M4.8 12.6 9.7 17.4 19.2 7" />
    </Svg>
  )
}

export function IconMinus(props) {
  return (
    <Svg {...props}>
      <path d="M5 12h14" />
    </Svg>
  )
}

export function IconPlus(props) {
  return (
    <Svg {...props}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  )
}
