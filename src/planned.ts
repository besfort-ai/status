import { maintenance, type Maintenance } from './config.ts';

/** The planned maintenance of a service at a time in seconds, or undefined without one. */
export const plannedAt = (id: string, at: number): Maintenance | undefined =>
  maintenance.find(({ from, to, services }) =>
    services.includes(id) && Date.parse(from) <= at * 1000 && at * 1000 < Date.parse(to));
