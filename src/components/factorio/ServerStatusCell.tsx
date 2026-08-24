'use client'
import React from 'react'
import type { DefaultCellComponentProps } from 'payload'
import { ServerActions } from './ServerActions'

// List-view cell for the ui column.
export function ServerStatusCell({ rowData }: DefaultCellComponentProps) {
  if (!rowData?.id) return null
  return <ServerActions id={String(rowData.id)} />
}
