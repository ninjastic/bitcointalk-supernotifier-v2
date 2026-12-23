export type TrackingResult<T> = { status: 'created'; item: T } | { status: 'already_tracked' };

export function trackingResult<T>(item: T | undefined): TrackingResult<T> {
  return item === undefined ? { status: 'already_tracked' } : { status: 'created', item };
}
