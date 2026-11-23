import { readFileSync } from "node:fs";
export interface MqttConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  clientId: string;
  ca?: Buffer;
}
export function mqttConfigFromEnv(env = process.env): MqttConfig | undefined {
  if (env.KIT_MQTT_ENABLED !== "1") return undefined;
  const host = env.KIT_MQTT_HOST ?? "";
  const port = Number(env.KIT_MQTT_PORT ?? 8883);
  const clientId = env.KIT_MQTT_CLIENT_ID ?? "backend-worker-1";
  if (
    !/^[A-Za-z0-9.-]+$/.test(host) ||
    /\s/u.test(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(clientId) ||
    /\s/u.test(clientId) ||
    !env.KIT_MQTT_USERNAME ||
    !env.KIT_MQTT_PASSWORD
  )
    throw new Error("MQTT_CONFIG_REQUIRED");
  return {
    host,
    port,
    clientId,
    username: env.KIT_MQTT_USERNAME,
    password: env.KIT_MQTT_PASSWORD,
    ...(env.KIT_MQTT_CA_FILE ? { ca: readFileSync(env.KIT_MQTT_CA_FILE) } : {}),
  };
}
