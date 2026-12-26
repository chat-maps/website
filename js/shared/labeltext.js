// SPDX-License-Identifier: AGPL-3.0-only
// What a feature is labelled: a route's ref, else its name (or a plugin's name for it, _name).
// Here, not in js/map/core/labels.js, for the readers' worker to join a layer's pieces by
// (js/shared/joined.js, #1145).
export const labelText = (props) => {
  if (!props) return "";
  if (props.type === "route" && typeof props.ref === "string" && props.ref.trim()) return props.ref.trim();
  const name = typeof props.name === "string" ? props.name : props._name; // (or a plugin's name for it: a run's piste:name)
  return typeof name === "string" ? name.trim() : "";
};
