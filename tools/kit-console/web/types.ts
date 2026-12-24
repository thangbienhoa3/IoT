import type { DoorPresence } from "../src/mqtt-protocol.js";
import type { FaceDevice } from "./face-panel.js";

export type Session = {
  user: { id: string; username: string };
  csrf_token: string;
  expires_at: string;
};
export type Device = FaceDevice & {
  presence: "online" | "stale" | "offline";
  transport: "mqtt" | "ws";
  paired: number;
  door?: DoorPresence | null;
  ip: string;
  firmware: string;
  last_seen: number;
  running_partition?: "ota_0" | "ota_1";
  app_version?: string;
  profile?: "mqtt" | "face" | "secure";
  security_floor?: number;
};
export type Snapshot = {
  devices: Device[];
  ota_enabled?: boolean;
};
export const presenceLabels: Record<Device["presence"], string> = {
  online: "Trực tuyến",
  stale: "Chậm tín hiệu",
  offline: "Ngoại tuyến",
};
