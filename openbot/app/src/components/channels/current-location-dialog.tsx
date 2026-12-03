import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { type LocationResult, needsCurrentLocation, readCurrentLocation } from "./current-location";

type LocationRequest = { resolve: (result: LocationResult | null) => void };

async function browserAlreadyAllowsLocation(): Promise<boolean> {
  try {
    return (await navigator.permissions?.query({ name: "geolocation" }))?.state === "granted";
  } catch {
    return false;
  }
}

export function useLocationConsent(enabled: boolean, channelId?: string) {
  const pending = useRef<LocationRequest | null>(null);
  const [request, setRequest] = useState<{ pending: LocationRequest; confirm: boolean } | null>(null);

  useEffect(() => () => {
    pending.current?.resolve(null);
    pending.current = null;
  }, [channelId, enabled]);

  const finish = useCallback((current: LocationRequest, result: LocationResult) => {
    if (pending.current !== current) return;
    pending.current = null;
    setRequest(null);
    current.resolve(result);
  }, []);

  const read = useCallback(async (current: LocationRequest) => {
    if (pending.current !== current) return;
    setRequest({ pending: current, confirm: false });
    const result = await readCurrentLocation().catch(() => ({ failure: "unavailable" } as const));
    finish(current, result);
  }, [finish]);

  const ask = useCallback((message: string): Promise<LocationResult | null> | undefined => {
    if (!enabled || !needsCurrentLocation(message)) return;
    if (pending.current) return Promise.resolve(null);
    return new Promise((resolve) => {
      const next = { resolve };
      pending.current = next;
      setRequest({ pending: next, confirm: false });
      void browserAlreadyAllowsLocation().then((alreadyAllowed) => {
        if (pending.current !== next) return;
        if (alreadyAllowed) {
          // The browser reuses saved grants without a prompt. Ask for this use in the chat.
          setRequest({ pending: next, confirm: true });
        } else {
          void read(next);
        }
      });
    });
  }, [enabled, read]);

  return {
    ask,
    notice: request && enabled && pending.current === request.pending ? (
      request.confirm ? (
        <CurrentLocationDialog
          allow={() => void read(request.pending)}
          deny={() => finish(request.pending, { failure: "denied" })}
        />
      ) : <p role="status" className="pb-2 text-sm text-muted-foreground">Esperando el permiso o la ubicación del navegador…</p>
    ) : null,
  };
}

function CurrentLocationDialog({ allow, deny }: { allow: () => void; deny: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) deny(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>¿Compartir tu ubicación con OpenDuet?</DialogTitle>
          <DialogDescription>
            El navegador ya concedió el permiso al sitio. Si aceptas, OpenDuet leerá tu ubicación
            una vez y la incluirá en el mensaje. Puede compartirla con el proveedor de mapas para
            resolver la consulta.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-wrap">
          <Button variant="outline" onClick={deny}>No compartir</Button>
          <Button onClick={allow}>Compartir esta vez</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
