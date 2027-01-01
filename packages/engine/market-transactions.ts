import { indexed, integer, listOf, lookup, present, size, sum, type Data, zip } from "./collections.ts";

export function purchase_payment_policy(has_ability: any) {
  const ability_name = listOf(["華文傳媒", "國際線"]).find((name) => has_ability(name)) ?? null;
  return {
    type: "propaganda_then_money_shortfall",
    active: ability_name != null,
    ability_name,
    eligible_cost: "propaganda",
    allocation_scope: "batch",
  };
}

export function allocate_purchase_payments(
  player_resources: Record<string, number>,
  policy: Data,
  cards: any,
  effective_costs: any,
) {
  let cost, can_substitute, index;

  cards = listOf(cards ?? []);
  effective_costs = listOf(effective_costs ?? []);
  if (size(cards) !== size(effective_costs)) {
    throw new Error("cards and effective_costs must have equal length");
  }
  const eligible = listOf(effective_costs).map(
    (cost) => present(policy.active) && integer(lookup(cost ?? {}, policy.eligible_cost, 0) || 0) > 0,
  );
  const payments: any[] = [];
  for ([cost, can_substitute] of zip(effective_costs, eligible)) {
    payments.push({
      money: integer((cost ?? {}).money ?? 0),
      propaganda: present(can_substitute) ? 0 : integer((cost ?? {}).propaganda ?? 0),
    });
  }
  const fixed_propaganda = sum(listOf(payments).map((payment) => payment.propaganda));
  let remaining_propaganda = Math.max(0, integer(player_resources.propaganda ?? 0) - fixed_propaganda);
  const substitution_money = listOf(cards).map((_) => 0);
  for ([index, [cost, can_substitute]] of indexed(zip(effective_costs, eligible))) {
    if (!present(can_substitute)) {
      continue;
    }
    const propaganda_cost = integer((cost ?? {}).propaganda ?? 0);
    const propaganda_payment = Math.min(remaining_propaganda, propaganda_cost);
    const money_shortfall = propaganda_cost - propaganda_payment;
    payments[index].propaganda = propaganda_payment;
    payments[index].money += money_shortfall;
    substitution_money[index] = money_shortfall;
    remaining_propaganda -= propaganda_payment;
  }
  const payment_total: Data = {
    money: sum(listOf(payments).map((payment) => payment.money)),
    propaganda: sum(listOf(payments).map((payment) => payment.propaganda)),
  };
  const success =
    integer(player_resources.money ?? 0) >= payment_total.money &&
    integer(player_resources.propaganda ?? 0) >= payment_total.propaganda;
  return { success, payment: payment_total, payments, substitution_money, policy };
}
