// Shared by the browser controls and both simulation engines.
export const defaultLeverage = 20;
export const maxLeverage = 50;

/** @param {number} value */
export function validLeverage(value) {
  return Number.isInteger(value) && value >= 1 && value <= maxLeverage;
}
