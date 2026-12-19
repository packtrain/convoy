export const DEFAULT_PRECHECK_SECONDS = 60;
export const MAX_PRECHECK_SECONDS = 600;

export function validPrecheckTimeout(seconds: number) {
  return Number.isInteger(seconds) && seconds >= 1 && seconds <= MAX_PRECHECK_SECONDS;
}
