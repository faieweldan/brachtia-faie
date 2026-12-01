import { useQuery } from "@tanstack/react-query";

import { dashboardPlaces } from "@/lib/dashboard-places.functions";
import { inResidence } from "@/lib/dashboard-places";

/** Which residence each record is in - read once, shared by every dashboard card. */
export const usePlaces = () =>
  useQuery({ queryKey: ["admin", "dashboard-places"], queryFn: () => dashboardPlaces() });

/** The Property filter as a test on a row: every row when no property is chosen. */
export function useKeep(property: string) {
  const places = usePlaces();
  return inResidence(places.data, property);
}
