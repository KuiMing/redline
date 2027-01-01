import { isRecord, listOf, lookup, size, zip } from "./collections.ts";

export function project_action_log(
  action_log: any,
  action_log_visibility: any,
  viewer_player_id: string | null = null,
) {
  if (viewer_player_id == null) {
    return listOf(action_log);
  }
  let visibility = listOf(action_log_visibility ?? []);
  if (size(visibility) < size(action_log)) {
    visibility = [...Array(size(action_log) - size(visibility)).fill(null), ...visibility];
  } else if (size(visibility) > size(action_log)) {
    visibility = visibility.slice(-size(action_log));
  }
  const viewer_key = String(viewer_player_id);
  return zip(action_log, visibility).map(([entry, rule]) =>
    isRecord(rule) ? lookup(rule.private_messages ?? {}, viewer_key) || rule.public_message || entry : entry,
  );
}
