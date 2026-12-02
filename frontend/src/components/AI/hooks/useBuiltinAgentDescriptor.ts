import { useQuery } from "@tanstack/react-query";
import { fetchDefaultAgent } from "~/api/auth.api";
import { getAiApiUrl } from "~/lib/constants";

export function useBuiltinAgentDescriptor(enabled: boolean) {
  const url = getAiApiUrl();
  return useQuery({
    queryKey: ["builtin-agent-descriptor", url],
    queryFn: async ({ signal }) => (await fetchDefaultAgent(signal)) ?? null,
    enabled: enabled && !!url,
    staleTime: 5 * 60 * 1000,
    retry: false,
  }).data;
}
