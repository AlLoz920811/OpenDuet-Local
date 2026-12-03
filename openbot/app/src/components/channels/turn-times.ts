import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { tryClient } from "@/lib/client";
import { replyOwner } from "@/lib/channels/finished-replies";
import { queryClient } from "@/query-client";

export type TurnTimes = Record<string, { started: number; ended?: number }>;
const empty: TurnTimes = {};

export function useTurnTimes(channel: string, thread: string, following = false) {
  const scope = ["turn-times", replyOwner(), channel, thread];
  const localKey = [...scope, "live"];
  const local = useQuery({ queryKey: localKey, queryFn: () => empty, enabled: false });
  const history = useQuery({
    queryKey: scope, staleTime: 30_000, retry: false,
    queryFn: async ({ signal }): Promise<TurnTimes> => {
      const response = await tryClient(`/api/channels/${encodeURIComponent(channel)}/turn-times`, { signal });
      if (!response.ok) throw new Error("Sin datos de tiempo");
      return (await response.json()).times;
    },
  });
  const wasFollowing = useRef(false);
  useEffect(() => {
    if (wasFollowing.current && !following) void history.refetch();
    wasFollowing.current = following;
  }, [following, history.refetch]);

  return {
    times: { ...history.data, ...local.data },
    markStart(id: string) {
      queryClient.setQueryData<TurnTimes>(localKey, (times) => ({ ...times, [id]: { started: Date.now() } }));
    },
    markEnd(id: string) {
      queryClient.setQueryData<TurnTimes>(localKey, (times) => {
        const turn = times?.[id];
        return turn ? { ...times, [id]: { ...turn, ended: Date.now() } } : times;
      });
    },
  };
}
