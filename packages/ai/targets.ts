export type PublicThreat = {
  id: string;
  condition_progress?: number;
  organization_counts?: { total?: number };
};

type Target = { player_id?: string; id?: string; town?: string };

type PendingChoice = {
  type: string;
  targets?: Target[];
  multi_select?: boolean;
  count?: number;
  min_count?: number | null;
  cards?: unknown[];
};

export function assess(opponents: PublicThreat[]) {
  const threats = new Map(
    opponents.map((player) => [
      player.id,
      {
        progress: Number(player.condition_progress ?? 0),
        total: Number(player.organization_counts?.total ?? 0),
      },
    ]),
  );

  // Keep the order of the offered targets on exact ties, not the seating order.
  function compare(a?: string, b?: string) {
    const left = threats.get(a ?? "");
    const right = threats.get(b ?? "");
    return (right?.progress ?? -1) - (left?.progress ?? -1) || (right?.total ?? -1) - (left?.total ?? -1);
  }

  const leader = [...threats.keys()].sort(compare).at(0);
  return {
    leader,
    bestTarget(ids: string[]) {
      return ids.slice().sort(compare)[0];
    },
    maxProgress: threats.get(leader ?? "")?.progress ?? 0,
    hasOrganizations: opponents.some((player) => (player.organization_counts?.total ?? 0) > 0),
    bestDissolveTarget(targets: Target[]) {
      const [id] = targets.map((target) => target.player_id).sort(compare);
      return { id, progress: threats.get(id ?? "")?.progress ?? 0 };
    },
    choiceIndex(choice: PendingChoice, liveTargets?: Target[]): number | number[] | null {
      if (choice.type === "target_choice") {
        const targets = choice.targets ?? [];
        const ids = targets.map((target) => target.player_id || target.id);
        let ranked = ids.map((_, i) => i);
        // A saved 國安部 menu can predate the discard check. Preserve the offered indices.
        if (liveTargets) {
          ranked = ranked.filter((i) =>
            liveTargets.some((target) => target.player_id === ids[i] && target.town === targets[i].town),
          );
          if (!ranked.length) return null;
        }
        ranked.sort((a, b) => compare(ids[a], ids[b]));
        if (choice.multi_select) {
          return ranked.slice(0, choice.count ?? 0).sort((a, b) => a - b);
        }
        return ranked[0] ?? 0;
      }
      if (choice.type === "multi_card_choice") {
        const count = Math.min(choice.min_count ?? choice.count ?? 0, choice.cards?.length ?? 0);
        return Array.from({ length: count }, (_, i) => i);
      }
      return 0;
    },
  };
}

export type Assessment = ReturnType<typeof assess>;
