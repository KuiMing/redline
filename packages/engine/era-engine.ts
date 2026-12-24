import { contains, entries, listOf, lookup, present, type Data } from "./collections.ts";

export class EraEngine {
  activated!: Set<string>;
  active!: Data;
  era_defs!: Data;
  constructor(era_definitions: Data[]) {
    this.era_defs = Object.fromEntries(listOf(era_definitions).map((e) => [e.id, e]));
    this.active = {};
    this.activated = new Set<any>();
  }

  _activated_ids() {
    if (!Object.hasOwn(this, "activated")) {
      this.activated = new Set(listOf(Object.keys(this.active)));
    }
    return this.activated;
  }

  activate_era(era_id: string): boolean {
    let remaining;
    const era = lookup(this.era_defs, era_id);
    const activated = this._activated_ids();
    if (!present(era) || contains(activated, era_id)) {
      return false;
    }
    const duration = era.duration ?? {};
    if ((duration.type ?? null) === "turns") {
      remaining = duration.value ?? 0;
    } else if ((duration.type ?? null) === "permanent") {
      remaining = null;
    } else {
      remaining = null;
    }
    this.active[era_id] = { remaining, definition: era };
    activated.add(era_id);
    return true;
  }

  tick() {
    let era_id, data;
    const expired: any[] = [];
    for ([era_id, data] of entries(this.active)) {
      if (data.remaining == null) {
        continue;
      }
      data.remaining -= 1;
      if (data.remaining <= 0) {
        expired.push(era_id);
      }
    }
    for (era_id of expired) {
      delete this.active[era_id];
    }
    return expired;
  }

  get_active_eras() {
    return listOf(Object.keys(this.active));
  }

  get_activated_eras() {
    return listOf(this._activated_ids());
  }

  get_active_era_details() {
    let era_id, data;
    const details: any[] = [];
    for ([era_id, data] of entries(this.active)) {
      const era = data.definition || lookup(this.era_defs, era_id) || {};
      const duration = era.duration ?? {};
      details.push({
        id: era_id,
        name: era.name ?? era_id,
        trigger: era.trigger ?? null,
        duration,
        remaining: data.remaining ?? null,
        effects: era.effects ?? {},
      });
    }
    return details;
  }

  is_active(era_id: string): boolean {
    return contains(this.active, era_id);
  }

  get_definition(era_id: string) {
    return lookup(this.era_defs, era_id);
  }
}
