import { describe, expect, it } from 'vitest'
import { squarePlan } from './ocrPad'

describe('squarePlan', () => {
  it('pads a portrait page to a square of its height', () => {
    expect(squarePlan(1236, 1600)).toEqual({ side: 1600, drawW: 1236, drawH: 1600 })
  })
  it('pads a landscape page to a square of its width', () => {
    expect(squarePlan(1600, 900)).toEqual({ side: 1600, drawW: 1600, drawH: 900 })
  })
  it('leaves a square as it is', () => {
    expect(squarePlan(800, 800)).toEqual({ side: 800, drawW: 800, drawH: 800 })
  })
  it('scales anything over 2000 px down, keeping the aspect ratio', () => {
    const p = squarePlan(2000, 4000)
    expect(p).toEqual({ side: 2000, drawW: 1000, drawH: 2000 })
    expect(squarePlan(3000, 3000).side).toBe(2000)
  })
})
