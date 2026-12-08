import type {
  RemoteTrackSourceRef,
  TrackSourceType
} from "@soqaro/shared";

export type ProviderTrackSourceInput = {
  sourceType?: TrackSourceType | null;
  sourceRef?: RemoteTrackSourceRef | null;
};

export function resolveProviderTrackSource(
  input: ProviderTrackSourceInput | null | undefined
) {
  const sourceRef = input?.sourceRef;
  if (!sourceRef?.trackId?.trim()) {
    return null;
  }
  if (!input?.sourceType || input.sourceType === sourceRef.provider) {
    return sourceRef;
  }
  return null;
}
