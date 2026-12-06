import { ServiceError } from "../../services/provider/errors.mjs";

// Neutral reservations keep the original signed quote format and renderer defaults.
export function normalizeStudioView(view, status = 400) {
  if (view === undefined) return undefined;
  const angle = value => Number.isInteger(value) && value >= 0 && value < 360;
  if (!view || typeof view !== "object" || Object.keys(view).length !== 2 ||
      !angle(view.yaw) || !angle(view.pitch)) {
    throw new ServiceError(status, "Use a view with whole-degree yaw and pitch from 0 to 359.");
  }
  if (view.yaw === 0 && view.pitch === 0) return undefined;
  return { yaw: view.yaw, pitch: view.pitch };
}

export function sameStudioView(a, b) {
  return a?.yaw === b?.yaw && a?.pitch === b?.pitch;
}
