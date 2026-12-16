export interface Clock {
  /** Current time as epoch milliseconds UTC. */
  now(): number;
}
