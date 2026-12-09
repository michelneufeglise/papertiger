export interface SquarePlan {
  /** Side of the square canvas. */
  side: number
  /** Size the source image is drawn at (top-left corner). */
  drawW: number
  drawH: number
}

/**
 * The OCR model stretches its input to a square, so pages are padded to one (white on the right
 * and bottom) first. Anything larger than `maxSide` is scaled down to fit.
 */
export function squarePlan(width: number, height: number, maxSide = 2000): SquarePlan {
  const longest = Math.max(width, height)
  const k = longest > maxSide ? maxSide / longest : 1
  return { side: Math.round(longest * k), drawW: Math.round(width * k), drawH: Math.round(height * k) }
}
