import { useEffect, useState } from "react";
import type { ServerMessage, Snapshot } from "../shared/protocol.js";
import { forgetPageKey, readPageKey } from "./pageKey.js";

const RECONNECT_MS = 2000;
/** The close code the server uses after Sign out everywhere. */
const SIGNED_OUT = 1008;

/** When the latest successful poll started, on this page's clock (BUG-9). */
export interface Freshness {
  lastSuccessAt: number | null;
}

export function useSnapshot() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [connected, setConnected] = useState(true);
  const [freshness, setFreshness] = useState<Freshness | null>(null);
  const [pageKey] = useState(readPageKey);

  useEffect(() => {
    let socket: WebSocket | undefined;
    let retry: number | undefined;
    let disposed = false;

    if (pageKey === null) return;
    const connect = () => {
      // The server picks the first protocol, so the key is never echoed back.
      socket = new WebSocket(`ws://${location.host}/ws`, [
        "ccsm",
        `ccsm-key-${pageKey}`,
      ]);
      socket.onopen = () => {
        setConnected(true);
      };
      socket.onmessage = (event: MessageEvent<string>) => {
        const message = JSON.parse(event.data) as ServerMessage;
        if (message.type === "heartbeat") {
          const age = message.lastSuccessAgeMs;
          setFreshness({
            lastSuccessAt: age === null ? null : Date.now() - age,
          });
          return;
        }
        setSnapshot(message.snapshot);
      };
      socket.onclose = (event: CloseEvent) => {
        if (disposed) return;
        // Signed out everywhere (FR-48): reconnecting can't work, so the page shows the server's
        // "Not signed in" text instead of saying it's reconnecting (review of #121).
        if (event.code === SIGNED_OUT) {
          forgetPageKey();
          window.location.reload();
          return;
        }
        setConnected(false);
        setFreshness(null);
        retry = window.setTimeout(connect, RECONNECT_MS);
      };
    };
    connect();

    return () => {
      disposed = true;
      window.clearTimeout(retry);
      socket?.close();
    };
  }, [pageKey]);

  return { snapshot, connected, freshness, signedIn: pageKey !== null };
}
